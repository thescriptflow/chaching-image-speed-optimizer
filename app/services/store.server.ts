import type { PrismaClient } from "@prisma/client";
import prismaDefault from "../db.server";
import { classifyScannedImage } from "../lib/classify";
import {
  CREDIT_REASON,
  DEFAULT_SETTINGS,
  FREE_TIER_CREDITS,
  IMAGE_STATUS,
  JOB_STATUS,
} from "../lib/constants";
import type { SettingsInput } from "../lib/settings";
import { filenameFromUrl } from "../lib/templates";
import type { ImagePatch, ImageRow, OptimizerStore } from "./optimizer.server";
import type { ProductImage } from "./shopify/products.server";

type Db = PrismaClient;

/** Settings for a shop, created with defaults (plus the free-tier credits) on first use. */
export async function getSettings(shop: string, db: Db = prismaDefault) {
  const existing = await db.shopSettings.findUnique({ where: { shop } });
  if (existing) return existing;
  return db.$transaction(async (tx) => {
    const created = await tx.shopSettings.upsert({
      where: { shop },
      create: { shop, ...DEFAULT_SETTINGS },
      update: {},
    });
    const grants = await tx.creditLedger.count({
      where: { shop, reason: CREDIT_REASON.FREE_TIER_GRANT },
    });
    if (grants === 0) {
      await tx.creditLedger.create({
        data: { shop, delta: FREE_TIER_CREDITS, reason: CREDIT_REASON.FREE_TIER_GRANT },
      });
    }
    return created;
  });
}

export async function saveSettings(shop: string, input: SettingsInput, db: Db = prismaDefault) {
  await getSettings(shop, db);
  return db.shopSettings.update({ where: { shop }, data: input });
}

export async function getCreditBalance(shop: string, db: Db = prismaDefault): Promise<number> {
  const sum = await db.creditLedger.aggregate({ where: { shop }, _sum: { delta: true } });
  return sum._sum.delta ?? 0;
}

/**
 * Upsert scanned images. Existing optimized/restored/failed records keep their
 * status; only pending/skipped ones are re-classified so a rescan is idempotent.
 */
export async function upsertScannedImages(
  shop: string,
  images: ProductImage[],
  minBytes: number,
  db: Db = prismaDefault,
): Promise<ImageRow[]> {
  const rows: ImageRow[] = [];
  for (const img of images) {
    const cls = classifyScannedImage(img, minBytes);
    const common = {
      productId: img.productId,
      productTitle: img.productTitle,
      position: img.position,
      width: img.width,
      height: img.height,
      mimeType: img.mimeType,
    };
    const existing = await db.imageRecord.findUnique({
      where: { shop_mediaId: { shop, mediaId: img.mediaId } },
    });
    let record;
    if (!existing) {
      record = await db.imageRecord.create({
        data: {
          shop,
          mediaId: img.mediaId,
          originalUrl: img.url,
          originalBytes: img.fileSize,
          originalAlt: img.alt,
          originalFilename: filenameFromUrl(img.url),
          status: cls.status,
          skipReason: cls.skipReason,
          ...common,
        },
      });
    } else {
      const reclassify =
        existing.status === IMAGE_STATUS.PENDING || existing.status === IMAGE_STATUS.SKIPPED;
      record = await db.imageRecord.update({
        where: { id: existing.id },
        data: {
          ...common,
          ...(reclassify
            ? {
                originalUrl: img.url,
                originalBytes: img.fileSize,
                originalAlt: img.alt,
                status: cls.status,
                skipReason: cls.skipReason,
              }
            : {}),
        },
      });
    }
    rows.push(toImageRow(record));
  }
  return rows;
}

type RecordLike = {
  id: string;
  shop: string;
  productId: string;
  mediaId: string;
  originalMediaId: string | null;
  productTitle: string;
  originalUrl: string;
  mimeType: string | null;
  originalAlt: string | null;
};

export function toImageRow(r: RecordLike): ImageRow {
  return {
    id: r.id,
    shop: r.shop,
    productId: r.productId,
    mediaId: r.mediaId,
    originalMediaId: r.originalMediaId,
    productTitle: r.productTitle,
    originalUrl: r.originalUrl,
    mimeType: r.mimeType,
    originalAlt: r.originalAlt,
  };
}

/** Prisma-backed implementation of the pipeline's persistence interface. */
export function createPrismaOptimizerStore(db: Db = prismaDefault): OptimizerStore {
  return {
    async updateImage(id: string, patch: ImagePatch) {
      await db.imageRecord.update({ where: { id }, data: patch });
    },
    async recordBackup(imageId, shop, driver, receipt) {
      await db.backup.create({
        data: {
          shop,
          imageId,
          driver,
          key: receipt.key,
          bytes: receipt.bytes,
          mimeType: receipt.mimeType,
          filename: receipt.filename,
          alt: receipt.alt,
          sha256: receipt.sha256,
        },
      });
    },
    async getLatestBackup(imageId) {
      const b = await db.backup.findFirst({
        where: { imageId, restoredAt: null },
        orderBy: { createdAt: "desc" },
      });
      return b
        ? { id: b.id, key: b.key, sha256: b.sha256, mimeType: b.mimeType, filename: b.filename, alt: b.alt }
        : null;
    },
    async markBackupRestored(id) {
      await db.backup.update({ where: { id }, data: { restoredAt: new Date() } });
    },
    getCreditBalance: (shop) => getCreditBalance(shop, db),
    async spendCredit(shop, imageId, jobId) {
      await db.creditLedger.create({
        data: { shop, imageId, jobId: jobId ?? null, delta: -1, reason: CREDIT_REASON.OPTIMIZE },
      });
    },
    async refundCredit(shop, imageId, jobId) {
      await db.creditLedger.create({
        data: { shop, imageId, jobId: jobId ?? null, delta: 1, reason: CREDIT_REASON.REFUND },
      });
    },
  };
}

export async function getDashboardStats(shop: string, db: Db = prismaDefault) {
  const [grouped, optimizedSums, credits, activeJob, recentJobs, lifetimeOptimized] = await Promise.all([
    db.imageRecord.groupBy({ by: ["status"], where: { shop }, _count: { _all: true } }),
    db.imageRecord.aggregate({
      where: { shop, status: IMAGE_STATUS.OPTIMIZED },
      _sum: { originalBytes: true, optimizedBytes: true },
    }),
    getCreditBalance(shop, db),
    db.job.findFirst({
      where: { shop, status: { in: [JOB_STATUS.QUEUED, JOB_STATUS.RUNNING] } },
      orderBy: { createdAt: "desc" },
    }),
    db.job.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 5 }),
    // Lifetime successful optimizations = OPTIMIZE debits in the ledger (restores never remove them).
    db.creditLedger.count({ where: { shop, reason: CREDIT_REASON.OPTIMIZE } }),
  ]);
  const counts: Record<string, number> = {};
  let scanned = 0;
  for (const g of grouped) {
    counts[g.status] = g._count._all;
    scanned += g._count._all;
  }
  const originalBytes = optimizedSums._sum.originalBytes ?? 0;
  const optimizedBytes = optimizedSums._sum.optimizedBytes ?? 0;
  return {
    scanned,
    counts,
    optimized: counts[IMAGE_STATUS.OPTIMIZED] ?? 0,
    lifetimeOptimized,
    bytesSaved: Math.max(0, originalBytes - optimizedBytes),
    originalBytes,
    credits,
    activeJob,
    recentJobs,
  };
}

/** Jobs that were running when the server restarted never finish; mark them failed. */
export async function failStaleJobs(shop: string, maxAgeMs = 30 * 60 * 1000, db: Db = prismaDefault) {
  await db.job.updateMany({
    where: {
      shop,
      status: { in: [JOB_STATUS.QUEUED, JOB_STATUS.RUNNING] },
      createdAt: { lt: new Date(Date.now() - maxAgeMs) },
    },
    data: { status: JOB_STATUS.FAILED, error: "Interrupted (server restarted)", finishedAt: new Date() },
  });
}

/** Optimized images that can still be restored. */
export async function listRestorableImages(shop: string, db: Db = prismaDefault) {
  return db.imageRecord.findMany({
    where: { shop, status: IMAGE_STATUS.OPTIMIZED, backupKey: { not: null } },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
}
