import type { PrismaClient } from "@prisma/client";
import prismaDefault from "../db.server";
import { classifyScannedImage } from "../lib/classify";
import {
  CREDIT_POOL,
  CREDIT_REASON,
  DEFAULT_SETTINGS,
  FREE_TIER_CREDITS,
  IMAGE_STATUS,
  JOB_STATUS,
} from "../lib/constants";
import { monthKey } from "../lib/plans";
import type { SettingsInput } from "../lib/settings";
import { filenameFromUrl } from "../lib/templates";
import type { ImagePatch, ImageRow, OptimizerStore } from "./optimizer.server";
import type { ProductImage } from "./shopify/products.server";

type Db = PrismaClient;

/** Settings for a shop, created with defaults (plus the free-tier credits) on first use. */
export async function getSettings(shop: string, db: Db = prismaDefault) {
  const existing = await db.shopSettings.findUnique({ where: { shop } });
  if (existing) return existing;
  // Concurrent first loads (embedded app fires several requests at once) used to race on
  // upsert -> P2002. INSERT ... ON CONFLICT DO NOTHING is atomic; only the request that
  // actually inserted the row grants the free-tier credits.
  try {
    await db.$transaction(async (tx) => {
      const { count } = await tx.shopSettings.createMany({
        data: [{ shop, ...DEFAULT_SETTINGS, freePeriod: monthKey(new Date()) }],
        skipDuplicates: true,
      });
      if (count === 0) return;
      const grants = await tx.creditLedger.count({ where: { shop, reason: CREDIT_REASON.FREE_TIER_GRANT } });
      if (grants === 0) {
        await tx.creditLedger.create({
          data: { shop, delta: FREE_TIER_CREDITS, reason: CREDIT_REASON.FREE_TIER_GRANT },
        });
      }
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  return db.shopSettings.findUniqueOrThrow({ where: { shop } });
}

export async function saveSettings(shop: string, input: SettingsInput, db: Db = prismaDefault) {
  await getSettings(shop, db);
  return db.shopSettings.update({ where: { shop }, data: input });
}

function isUniqueViolation(err: unknown) {
  return (err as { code?: string })?.code === "P2002";
}

async function poolBalance(shop: string, pool: string, db: Db) {
  const sum = await db.creditLedger.aggregate({ where: { shop, pool }, _sum: { delta: true } });
  return sum._sum.delta ?? 0;
}

/**
 * Top the free pool back up to FREE_TIER_CREDITS once per UTC month.
 * Idempotent: the ledger refKey free:<shop>:<YYYY-MM> is unique.
 */
export async function ensureMonthlyFreeCredits(shop: string, db: Db = prismaDefault, now = new Date()) {
  const settings = await getSettings(shop, db);
  const period = monthKey(now);
  if (settings.freePeriod === period) return;
  const free = await poolBalance(shop, CREDIT_POOL.FREE, db);
  const topUp = Math.max(0, FREE_TIER_CREDITS - free);
  if (topUp > 0) {
    try {
      await db.creditLedger.create({
        data: { shop, delta: topUp, reason: CREDIT_REASON.FREE_MONTHLY_TOPUP, pool: CREDIT_POOL.FREE, refKey: `free:${shop}:${period}` },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  await db.shopSettings.update({ where: { shop }, data: { freePeriod: period } });
}

export async function getCreditPools(shop: string, db: Db = prismaDefault, now = new Date()) {
  await ensureMonthlyFreeCredits(shop, db, now);
  const [free, paid] = await Promise.all([
    poolBalance(shop, CREDIT_POOL.FREE, db),
    poolBalance(shop, CREDIT_POOL.PAID, db),
  ]);
  return { free: Math.max(0, free), paid: Math.max(0, paid), total: free + paid };
}

export async function getCreditBalance(shop: string, db: Db = prismaDefault, now = new Date()): Promise<number> {
  return (await getCreditPools(shop, db, now)).total;
}

/** Spend one credit, free pool first. */
export async function spendOneCredit(shop: string, imageId: string | null, jobId: string | null, db: Db = prismaDefault) {
  const free = await poolBalance(shop, CREDIT_POOL.FREE, db);
  await db.creditLedger.create({
    data: {
      shop, imageId, jobId, delta: -1, reason: CREDIT_REASON.OPTIMIZE,
      pool: free > 0 ? CREDIT_POOL.FREE : CREDIT_POOL.PAID,
    },
  });
}

/**
 * Spend credits exactly once for `refKey` (free pool first). Returns false if
 * this refKey was already charged or the balance is too low.
 */
export async function spendCreditsOnce(
  args: { shop: string; refKey: string; reason: string; amount?: number; imageId?: string | null },
  db: Db = prismaDefault,
): Promise<boolean> {
  const amount = args.amount ?? 1;
  if ((await getCreditBalance(args.shop, db)) < amount) return false;
  const free = await poolBalance(args.shop, CREDIT_POOL.FREE, db);
  try {
    await db.creditLedger.create({
      data: {
        shop: args.shop, delta: -amount, reason: args.reason, refKey: args.refKey, imageId: args.imageId ?? null,
        pool: free >= amount ? CREDIT_POOL.FREE : CREDIT_POOL.PAID,
      },
    });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
}

/**
 * Add purchased credits for a charge exactly once. Returns true if credits
 * were added now, false if this charge was already credited.
 */
export async function grantPurchasedCredits(
  args: { shop: string; chargeId: string; credits: number },
  db: Db = prismaDefault,
): Promise<boolean> {
  try {
    await db.creditLedger.create({
      data: {
        shop: args.shop, delta: args.credits, reason: CREDIT_REASON.PURCHASE,
        pool: CREDIT_POOL.PAID, refKey: `purchase:${args.chargeId}`,
      },
    });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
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
      await spendOneCredit(shop, imageId, jobId ?? null, db);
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
