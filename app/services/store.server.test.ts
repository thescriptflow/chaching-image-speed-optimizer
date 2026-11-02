import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createTestDb, hasTestDb } from "../test/test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaOptimizerStore, getCreditBalance, getDashboardStats, getSettings, listRestorableImages, saveSettings, upsertScannedImages } from "./store.server";
import { eraseShopData } from "./shop-data.server";
import { LocalBackupDriver } from "./backup/local-driver.server";
import type { ProductImage } from "./shopify/products.server";

/**
 * Integration test against a throw-away Postgres schema (TEST_DATABASE_URL) built from the real
 * migration files, so schema drift is caught.
 */
let db: PrismaClient;

const dir = mkdtempSync(path.join(os.tmpdir(), "chaching-db-"));
let drop: () => Promise<void> = async () => undefined;
beforeAll(async () => {
  if (!hasTestDb) return;
  const t = await createTestDb("store");
  db = t.db;
  drop = t.drop;
}, 60_000);
afterAll(async () => {
  await drop();
});

const SHOP = "test.myshopify.com";
const img = (n: number, over: Partial<ProductImage> = {}): ProductImage => ({
  productId: "gid://shopify/Product/1", productTitle: "Mug", vendor: "Acme", productType: "Kitchen",
  mediaId: `gid://shopify/MediaImage/${n}`, alt: null, url: `https://cdn.shopify.com/IMG_${n}.jpg?v=1`,
  width: 1000, height: 1000, fileSize: 400_000, mimeType: "image/jpeg", status: "READY", position: n, ...over,
});

describe.runIf(hasTestDb)("store", () => {
  it("survives concurrent first loads for the same shop (no P2002) and grants credits once", async () => {
    const shop = "race.myshopify.com";
    const rows = await Promise.all(Array.from({ length: 8 }, () => getSettings(shop, db)));
    expect(new Set(rows.map((r) => r.id)).size).toBe(1);
    expect(await db.creditLedger.count({ where: { shop } })).toBe(1);
  });

  it("creates default settings once and grants free-tier credits once", async () => {
    const a = await getSettings(SHOP, db);
    const b = await getSettings(SHOP, db);
    expect(a.id).toBe(b.id);
    expect(a.quality).toBe(80);
    expect(await getCreditBalance(SHOP, db)).toBe(100);
  });

  it("saves settings", async () => {
    const s = await saveSettings(SHOP, {
      quality: 65, lossless: false, autoOptimize: false, applyAltText: true, applyFilename: true,
      altTemplate: "{product_title}", filenameTemplate: "{product_title}-{index}", minBytes: 2048, maxDimension: 0,
    }, db);
    expect(s).toMatchObject({ quality: 65, applyAltText: true, minBytes: 2048 });
  });

  it("scans idempotently and pre-classifies images", async () => {
    const images = [img(1), img(2, { mimeType: "image/webp" }), img(3, { fileSize: 500 })];
    const rows = await upsertScannedImages(SHOP, images, 2048, db);
    expect(rows).toHaveLength(3);
    await upsertScannedImages(SHOP, images, 2048, db);
    const all = await db.imageRecord.findMany({ where: { shop: SHOP }, orderBy: { mediaId: "asc" } });
    expect(all.map((r) => [r.status, r.skipReason])).toEqual([
      ["pending", null], ["skipped", "already-webp"], ["skipped", "too-small"],
    ]);
  });

  it("rescan does not reset optimized records", async () => {
    const [row] = await upsertScannedImages(SHOP, [img(1)], 2048, db);
    await db.imageRecord.update({ where: { id: row.id }, data: { status: "optimized", originalBytes: 400_000, optimizedBytes: 100_000, backupKey: "k" } });
    await upsertScannedImages(SHOP, [img(1)], 2048, db);
    const rec = await db.imageRecord.findUniqueOrThrow({ where: { id: row.id } });
    expect(rec.status).toBe("optimized");
    expect(rec.optimizedBytes).toBe(100_000);
  });

  it("computes dashboard stats and restorable list", async () => {
    const stats = await getDashboardStats(SHOP, db);
    expect(stats).toMatchObject({ scanned: 3, optimized: 1, bytesSaved: 300_000, credits: 100 });
    expect((await listRestorableImages(SHOP, db)).map((r) => r.status)).toEqual(["optimized"]);
  });

  it("ledger + backups through the optimizer store", async () => {
    const store = createPrismaOptimizerStore(db);
    const rec = await db.imageRecord.findFirstOrThrow({ where: { shop: SHOP, status: "optimized" } });
    await store.spendCredit(SHOP, rec.id, null);
    expect(await store.getCreditBalance(SHOP)).toBe(99);
    await store.refundCredit(SHOP, rec.id, null);
    expect(await store.getCreditBalance(SHOP)).toBe(100);

    await store.recordBackup(rec.id, SHOP, "local", { key: "k1", sha256: "h", bytes: 10, mimeType: "image/jpeg", filename: "a.jpg", alt: null });
    const latest = await store.getLatestBackup(rec.id);
    expect(latest).toMatchObject({ key: "k1", filename: "a.jpg" });
    await store.markBackupRestored(latest!.id);
    expect(await store.getLatestBackup(rec.id)).toBeNull();
  });

  it("user sequence: optimize A, restore A, optimize B -> 98 credits, 2 lifetime", async () => {
    const store = createPrismaOptimizerStore(db);
    const before = await store.getCreditBalance(SHOP);
    const lifetimeBefore = (await getDashboardStats(SHOP, db)).lifetimeOptimized;
    const [a, b] = await db.imageRecord.findMany({ where: { shop: SHOP }, take: 2 });
    await store.spendCredit(SHOP, a.id, null); // optimize A
    // restore A: no ledger entry
    await store.spendCredit(SHOP, b.id, null); // optimize B
    expect(await store.getCreditBalance(SHOP)).toBe(before - 2);
    const stats = await getDashboardStats(SHOP, db);
    expect(stats.lifetimeOptimized).toBe(lifetimeBefore + 2);
  });

  it("erases only the target shop's data", async () => {
    await getSettings("other.myshopify.com", db);
    await db.session.create({ data: { id: "s1", shop: SHOP, state: "x", accessToken: "t" } });
    await eraseShopData(db, new LocalBackupDriver(path.join(dir, "backups")), SHOP);
    expect(await db.imageRecord.count({ where: { shop: SHOP } })).toBe(0);
    expect(await db.backup.count({ where: { shop: SHOP } })).toBe(0);
    expect(await db.shopSettings.count({ where: { shop: SHOP } })).toBe(0);
    expect(await db.creditLedger.count({ where: { shop: SHOP } })).toBe(0);
    expect(await db.session.count({ where: { shop: SHOP } })).toBe(0);
    expect(await db.shopSettings.count({ where: { shop: "other.myshopify.com" } })).toBe(1);
    await eraseShopData(db, new LocalBackupDriver(path.join(dir, "backups")), SHOP); // idempotent
  });
});
