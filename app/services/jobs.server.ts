import { describeError } from "../lib/errors";
import db from "../db.server";
import {
  IMAGE_STATUS,
  JOB_STATUS,
  JOB_TYPE,
  type JobType,
  TEST_MODE_PRODUCT_LIMIT,
} from "../lib/constants";
import { planAutoOptimize } from "../lib/auto-optimize-runner";
import { previewTemplates } from "../lib/templates";
import { unauthenticated } from "../shopify.server";
import { getBackupDriver } from "./backup/index.server";
import { optimizeToWebp, clampQuality } from "./image-processing.server";
import { runJob, type JobItem, type JobPatch } from "./job-runner.server";
import {
  fetchImageBytes,
  type ImageRow,
  type OptimizeSettings,
  type OptimizerDeps,
} from "./optimizer.server";
import type { AdminClient } from "./shopify/graphql";
import { GraphqlMediaGateway } from "./shopify/media-gateway.server";
import { getProductImages, getProductImagesWithPending, type ProductImage } from "./shopify/products.server";
import {
  createPrismaOptimizerStore,
  failStaleJobs,
  getCreditBalance,
  getSettings,
  toImageRow,
  upsertScannedImages,
} from "./store.server";

export function buildDeps(admin: AdminClient): OptimizerDeps {
  return {
    store: createPrismaOptimizerStore(),
    backup: getBackupDriver(),
    media: new GraphqlMediaGateway(admin),
    fetchBytes: fetchImageBytes,
  };
}

const jobReporter = {
  async update(jobId: string, patch: JobPatch) {
    await db.job.update({ where: { id: jobId }, data: patch });
  },
};

export function toOptimizeSettings(
  s: Awaited<ReturnType<typeof getSettings>>,
  overrides: { quality?: number } = {},
): OptimizeSettings {
  return {
    quality: clampQuality(overrides.quality ?? s.quality),
    lossless: s.lossless,
    minBytes: s.minBytes,
    maxDimension: s.maxDimension,
    applyAltText: s.applyAltText,
    applyFilename: s.applyFilename,
    altTemplate: s.altTemplate,
    filenameTemplate: s.filenameTemplate,
  };
}

/** 1-based ordinal of each image within its product, for the {index} variable. */
function withProductContext(images: ProductImage[], rows: ImageRow[]): JobItem[] {
  const byMedia = new Map(images.map((i) => [i.mediaId, i]));
  const counters = new Map<string, number>();
  return rows.map((image) => {
    const n = (counters.get(image.productId) ?? 0) + 1;
    counters.set(image.productId, n);
    const src = byMedia.get(image.mediaId);
    return {
      image,
      product: { vendor: src?.vendor ?? "", productType: src?.productType ?? "", index: n },
    };
  });
}

export class JobStartError extends Error {}

async function assertNoActiveJob(shop: string) {
  await failStaleJobs(shop);
  const active = await db.job.findFirst({
    where: { shop, status: { in: [JOB_STATUS.QUEUED, JOB_STATUS.RUNNING] } },
  });
  if (active) throw new JobStartError("Another job is still running. Wait for it to finish first.");
}

/**
 * Create an optimize job for the selected products and run it in the
 * background of this server process. Progress is written to the Job row.
 * (A durable queue is the planned next step; see README.)
 */
export async function startOptimizeJob(args: {
  shop: string;
  admin: AdminClient;
  productIds: string[];
  quality?: number;
  testMode: boolean;
}) {
  const { shop, admin, testMode } = args;
  await assertNoActiveJob(shop);

  const productIds = testMode
    ? args.productIds.slice(0, TEST_MODE_PRODUCT_LIMIT)
    : args.productIds;
  if (productIds.length === 0) throw new JobStartError("Select at least one product.");

  const settings = await getSettings(shop);
  const options = toOptimizeSettings(settings, { quality: args.quality });
  const images = await getProductImages(admin, productIds);
  const rows = await upsertScannedImages(shop, images, settings.minBytes);

  const runnable = await db.imageRecord.findMany({
    where: {
      shop,
      id: { in: rows.map((r) => r.id) },
      status: { in: [IMAGE_STATUS.PENDING, IMAGE_STATUS.FAILED, IMAGE_STATUS.RESTORED] },
    },
    select: { id: true },
  });
  const runnableIds = new Set(runnable.map((r) => r.id));
  const items = withProductContext(
    images,
    rows.filter((r) => runnableIds.has(r.id)),
  );
  if (items.length === 0) {
    throw new JobStartError("Nothing to optimize: the selected images are already optimized, WebP or too small.");
  }

  const job = await db.job.create({
    data: {
      shop,
      type: JOB_TYPE.OPTIMIZE,
      testMode,
      total: items.length,
      params: JSON.stringify({ productIds, quality: options.quality }),
    },
  });

  launch(shop, job.id, JOB_TYPE.OPTIMIZE, items, options);
  return job;
}

export async function startRestoreJob(args: { shop: string; imageIds: string[] }) {
  const { shop } = args;
  await assertNoActiveJob(shop);
  const records = await db.imageRecord.findMany({
    where: { shop, id: { in: args.imageIds }, status: IMAGE_STATUS.OPTIMIZED },
  });
  if (records.length === 0) throw new JobStartError("Select at least one optimized image to restore.");
  const items: JobItem[] = records.map((r) => ({
    image: toImageRow(r),
    product: { vendor: "", productType: "", index: 1 },
  }));
  const settings = toOptimizeSettings(await getSettings(shop));
  const job = await db.job.create({
    data: { shop, type: JOB_TYPE.RESTORE, total: items.length, params: JSON.stringify({ imageIds: args.imageIds }) },
  });
  launch(shop, job.id, JOB_TYPE.RESTORE, items, settings);
  return job;
}

/**
 * Webhook entry point: optimize new images on one product if the shop has
 * auto-optimize on. Waits for running jobs and for media processing, and is
 * safe to call repeatedly (see planAutoOptimize / decideAutoOptimize).
 */
export async function startAutoOptimizeJob(args: { shop: string; admin: AdminClient; productId: string }) {
  const { shop, admin, productId } = args;
  const log = (m: string) => console.log(`[auto-optimize] ${shop} ${productId}: ${m}`);
  let images: ProductImage[] = [];
  let rows: ImageRow[] = [];
  const decision = await planAutoOptimize(`${shop}|${productId}`, {
    isEnabled: async () => (await getSettings(shop)).autoOptimize,
    hasActiveJob: async () => {
      await failStaleJobs(shop);
      return !!(await db.job.findFirst({ where: { shop, status: { in: [JOB_STATUS.QUEUED, JOB_STATUS.RUNNING] } } }));
    },
    credits: () => getCreditBalance(shop),
    snapshot: async () => {
      const settings = await getSettings(shop);
      const { images: ready, totalImages } = await getProductImagesWithPending(admin, productId);
      images = ready;
      rows = await upsertScannedImages(shop, ready, settings.minBytes);
      const current = await db.imageRecord.findMany({
        where: { shop, id: { in: rows.map((r) => r.id) } },
        select: { id: true, status: true },
      });
      return { totalImages, rows: current };
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log,
  });
  if (decision.action === "noop") return null;
  const params = JSON.stringify({ productIds: [productId], source: "webhook" });
  if (decision.action === "no-credits") {
    log("out of credits; recording a skipped Auto-optimize job");
    return db.job.create({
      data: {
        shop, type: JOB_TYPE.AUTO_OPTIMIZE, total: decision.imageIds.length, skipped: decision.imageIds.length,
        processed: decision.imageIds.length, status: JOB_STATUS.FAILED, params,
        error: "Skipped: out of credits", finishedAt: new Date(),
      },
    });
  }
  const settings = await getSettings(shop);
  const ids = new Set(decision.imageIds);
  const items = withProductContext(images, rows.filter((r) => ids.has(r.id)));
  const job = await db.job.create({
    data: { shop, type: JOB_TYPE.AUTO_OPTIMIZE, total: items.length, params },
  });
  log(`started Auto-optimize job ${job.id} for ${items.length} image(s)`);
  launch(shop, job.id, JOB_TYPE.AUTO_OPTIMIZE, items, toOptimizeSettings(settings));
  return job;
}

function launch(
  shop: string,
  jobId: string,
  type: JobType,
  items: JobItem[],
  settings: OptimizeSettings,
) {
  // Fire and forget: the HTTP response returns immediately.
  void (async () => {
    try {
      const { admin } = await unauthenticated.admin(shop);
      await runJob({ jobId, type, deps: buildDeps(admin), reporter: jobReporter, items, settings });
      // Keep the Speed report / health score in step with what the job changed.
      const productIds = [...new Set(items.map((i) => i.image.productId))].slice(0, 250);
      const { reauditProducts } = await import("./speed-report.server");
      await reauditProducts(shop, admin, productIds).catch((err) => console.error("[jobs] re-audit after job failed", err));
    } catch (err) {
      await jobReporter
        .update(jobId, {
          status: JOB_STATUS.FAILED,
          error: describeError(err),
          finishedAt: new Date(),
        })
        .catch(() => undefined);
    }
  })();
}

export interface SavingsPreviewRow {
  mediaId: string;
  productTitle: string;
  originalBytes: number;
  estimatedBytes: number | null;
  skipReason: string | null;
  newFilename: string;
  newAlt: string;
  currentAlt: string;
  currentFilename: string;
}

/**
 * Dry run: download up to `limit` images, compress in memory and report the
 * estimated savings. Nothing is uploaded or changed.
 */
export async function previewSavings(args: {
  admin: AdminClient;
  shop: string;
  productIds: string[];
  quality?: number;
  limit?: number;
}): Promise<SavingsPreviewRow[]> {
  const settings = await getSettings(args.shop);
  const options = toOptimizeSettings(settings, { quality: args.quality });
  const images = (await getProductImages(args.admin, args.productIds)).slice(0, args.limit ?? 6);

  const counters = new Map<string, number>();
  const templatePreview = previewTemplates(
    images.map((img) => {
      const n = (counters.get(img.productId) ?? 0) + 1;
      counters.set(img.productId, n);
      return {
        product_title: img.productTitle,
        vendor: img.vendor,
        product_type: img.productType,
        index: n,
        currentAlt: img.alt,
        currentFilename: decodeURIComponent(img.url.split("?")[0].split("/").pop() ?? ""),
      };
    }),
    { altTemplate: settings.altTemplate, filenameTemplate: settings.filenameTemplate },
  );

  const rows: SavingsPreviewRow[] = [];
  for (const [i, img] of images.entries()) {
    const t = templatePreview[i];
    let originalBytes = img.fileSize ?? 0;
    let estimatedBytes: number | null = null;
    let skipReason: string | null = null;
    try {
      const bytes = await fetchImageBytes(img.url);
      originalBytes = bytes.length;
      const res = await optimizeToWebp(bytes, {
        quality: options.quality,
        lossless: options.lossless,
        minBytes: options.minBytes,
        maxDimension: options.maxDimension,
      });
      if (res.status === "optimized") estimatedBytes = res.optimizedBytes;
      else skipReason = res.reason;
    } catch {
      skipReason = "invalid-image";
    }
    rows.push({
      mediaId: img.mediaId,
      productTitle: img.productTitle,
      originalBytes,
      estimatedBytes,
      skipReason,
      newFilename: settings.applyFilename ? t.newFilename : "",
      newAlt: settings.applyAltText ? t.newAlt : "",
      currentAlt: t.currentAlt,
      currentFilename: t.currentFilename,
    });
  }
  return rows;
}
