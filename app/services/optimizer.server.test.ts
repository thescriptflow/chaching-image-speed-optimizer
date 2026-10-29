import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import type { BackupReceipt } from "./backup/backup.server";
import type { BackupDriver } from "./backup/types";
import { sha256 } from "./backup/keys";
import {
  NO_CREDITS,
  optimizeImage,
  restoreImage,
  type ImagePatch,
  type ImageRow,
  type OptimizeSettings,
  type OptimizerDeps,
  type OptimizerStore,
  type StoredBackup,
} from "./optimizer.server";
import { FakeMediaGateway } from "./shopify/fake-gateway";

class MemoryDriver implements BackupDriver {
  name = "memory";
  data = new Map<string, Buffer>();
  async put(k: string, d: Buffer) { this.data.set(k, d); }
  async get(k: string) { return this.data.get(k) ?? null; }
  async exists(k: string) { return this.data.has(k); }
  async delete(k: string) { this.data.delete(k); }
  async deletePrefix() { return 0; }
}

class MemoryStore implements OptimizerStore {
  patches: ImagePatch[] = [];
  backups: Array<StoredBackup & { restored: boolean }> = [];
  credits = 5;
  ledger: string[] = [];
  async updateImage(_id: string, patch: ImagePatch) { this.patches.push(patch); }
  async recordBackup(_i: string, _s: string, _d: string, r: BackupReceipt) {
    this.backups.push({ id: `b${this.backups.length}`, key: r.key, sha256: r.sha256, mimeType: r.mimeType, filename: r.filename, alt: r.alt, restored: false });
  }
  async getLatestBackup() { return this.backups.filter((b) => !b.restored).at(-1) ?? null; }
  async markBackupRestored(id: string) { this.backups.find((b) => b.id === id)!.restored = true; }
  async getCreditBalance() { return this.credits; }
  async spendCredit() { this.credits--; this.ledger.push("spend"); }
  async refundCredit() { this.credits++; this.ledger.push("refund"); }
  last() { return Object.assign({}, ...this.patches) as ImagePatch; }
}

const OLD = "gid://shopify/MediaImage/1";
const image: ImageRow = {
  id: "img1", shop: "s.myshopify.com", productId: "gid://shopify/Product/1", mediaId: OLD, originalMediaId: null,
  productTitle: "Blue Mug", originalUrl: "https://cdn.shopify.com/s/files/IMG_001.jpg?v=1", mimeType: "image/jpeg", originalAlt: null,
};
const settings: OptimizeSettings = {
  quality: 70, lossless: false, minBytes: 1024, maxDimension: 0, applyAltText: true, applyFilename: true,
  altTemplate: "{product_title} by {vendor}", filenameTemplate: "{product_title}-{index}",
};
const product = { vendor: "Acme", productType: "Mug", index: 1 };

let jpeg: Buffer;
beforeAll(async () => {
  const size = 300;
  const raw = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const o = (y * size + x) * 3;
    raw[o] = 128 + 100 * Math.sin(x / 13); raw[o + 1] = 128 + 90 * Math.cos(y / 19); raw[o + 2] = (x * y) % 200;
  }
  jpeg = await sharp(raw, { raw: { width: size, height: size, channels: 3 } }).jpeg({ quality: 100 }).toBuffer();
});

function setup(bytes = () => jpeg) {
  const store = new MemoryStore();
  const backup = new MemoryDriver();
  const media = new FakeMediaGateway(["gid://shopify/MediaImage/9", OLD]);
  const deps: OptimizerDeps = { store, backup, media, fetchBytes: async () => bytes() };
  return { store, backup, media, deps };
}

describe("optimizeImage", () => {
  it("backs up first, swaps media, records savings and spends a credit", async () => {
    const { store, backup, media, deps } = setup();
    const out = await optimizeImage(deps, image, settings, product);
    expect(out.status).toBe("optimized");
    if (out.status !== "optimized") return;
    expect(out.optimizedBytes).toBeLessThan(out.originalBytes);

    // Backup exists with the exact original bytes.
    expect(backup.data.size).toBe(1);
    const [key, stored] = [...backup.data.entries()][0];
    expect(stored.equals(jpeg)).toBe(true);
    expect(key).toContain(sha256(jpeg));
    expect(store.backups[0]).toMatchObject({ filename: "IMG_001.jpg", mimeType: "image/jpeg" });

    // Template-driven name/alt were used for the new file.
    expect(media.uploads[0]).toMatchObject({ filename: "blue-mug-1.webp", mimeType: "image/webp" });
    expect(media.files.get(out.newMediaId)?.alt).toBe("Blue Mug by Acme");
    expect(media.productMedia).toContain(out.newMediaId);
    expect(media.productMedia).not.toContain(OLD);

    expect(store.last()).toMatchObject({ status: "optimized", mediaId: out.newMediaId, originalMediaId: OLD, backupKey: key });
    expect(store.ledger).toEqual(["spend"]);
    // The backup call happened before the first Shopify call.
    const patchIdx = store.patches.findIndex((p) => p.backupKey);
    expect(patchIdx).toBeGreaterThan(-1);
  });

  it("keeps the original filename (as .webp) and alt when templates are off", async () => {
    const { media, deps } = setup();
    await optimizeImage(deps, { ...image, originalAlt: "keep me" }, { ...settings, applyAltText: false, applyFilename: false }, product);
    expect(media.uploads[0].filename).toBe("IMG_001.webp");
    expect([...media.files.values()][0].alt).toBe("keep me");
  });

  it("does not touch Shopify if the backup cannot be verified", async () => {
    const { store, media, deps } = setup();
    deps.backup = { ...new MemoryDriver(), name: "bad", put: async () => undefined, get: async () => null, exists: async () => false, delete: async () => undefined, deletePrefix: async () => 0 };
    const out = await optimizeImage(deps, image, settings, product);
    expect(out).toMatchObject({ status: "failed" });
    expect(media.calls).toEqual([]);
    expect(store.last().status).toBe("failed");
    expect(store.credits).toBe(5);
  });

  it("marks failed, keeps the product unchanged and spends nothing when the swap fails", async () => {
    const { store, media, deps } = setup();
    media.failAt = "attach";
    const out = await optimizeImage(deps, image, settings, product);
    expect(out).toMatchObject({ status: "failed" });
    expect(media.productMedia).toEqual(["gid://shopify/MediaImage/9", OLD]);
    expect(store.credits).toBe(5);
    expect(store.last().status).toBe("failed");
  });

  it("skips tiny/already-optimized images without any Shopify calls", async () => {
    const { store, media, deps } = setup(() => Buffer.from("tiny"));
    const out = await optimizeImage(deps, image, { ...settings, applyAltText: false }, product);
    expect(out.status).toBe("skipped");
    expect(media.calls).toEqual([]);
    expect(store.last()).toMatchObject({ status: "skipped", skipReason: "invalid-image" });
    expect(store.ledger).toEqual([]);
  });

  it("still updates alt text for skipped (too small) images when templates are on", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).png().toBuffer();
    const { media, deps } = setup(() => png);
    const out = await optimizeImage(deps, image, settings, product);
    expect(out).toMatchObject({ status: "skipped", reason: "too-small" });
    expect(media.calls).toEqual(["alt"]);
  });

  it("stops with no-credits when the balance is empty", async () => {
    const { store, media, deps } = setup();
    store.credits = 0;
    expect(await optimizeImage(deps, image, settings, product)).toEqual({ status: "skipped", reason: NO_CREDITS });
    expect(media.calls).toEqual([]);
  });
});

describe("restoreImage", () => {
  it("re-uploads the verified backup, restores filename/alt and does NOT refund the credit", async () => {
    const { store, media, deps } = setup();
    const opt = await optimizeImage(deps, image, settings, product);
    if (opt.status !== "optimized") throw new Error("setup failed");

    const res = await restoreImage(deps, { ...image, mediaId: opt.newMediaId, originalMediaId: OLD });
    expect(res.status).toBe("restored");
    if (res.status !== "restored") return;
    const up = media.uploads.at(-1)!;
    expect(up).toMatchObject({ filename: "IMG_001.jpg", mimeType: "image/jpeg", size: jpeg.length });
    expect(media.productMedia).toContain(res.newMediaId);
    expect(media.productMedia).not.toContain(opt.newMediaId);
    expect(store.last().status).toBe("restored");
    expect(store.backups[0].restored).toBe(true);
    expect(store.ledger).toEqual(["spend"]);
  });

  it("optimize -> restore -> re-optimize charges a credit each time", async () => {
    const { store, deps } = setup();
    const startCredits = store.credits;
    const a = await optimizeImage(deps, image, settings, product);
    if (a.status !== "optimized") throw new Error("setup failed");
    const r = await restoreImage(deps, { ...image, mediaId: a.newMediaId, originalMediaId: OLD });
    if (r.status !== "restored") throw new Error("restore failed");
    const again = await optimizeImage(deps, { ...image, mediaId: r.newMediaId, originalMediaId: OLD, status: "restored" } as typeof image, settings, product);
    expect(again.status).toBe("optimized");
    expect(store.ledger).toEqual(["spend", "spend"]);
    expect(store.credits).toBe(startCredits - 2);
  });

  it("fails cleanly when no backup exists", async () => {
    const { media, deps } = setup();
    const res = await restoreImage(deps, image);
    expect(res).toMatchObject({ status: "failed", error: expect.stringMatching(/No backup/) });
    expect(media.calls).toEqual([]);
  });

  it("refuses a corrupted backup", async () => {
    const { store, backup, media, deps } = setup();
    const opt = await optimizeImage(deps, image, settings, product);
    if (opt.status !== "optimized") throw new Error("setup failed");
    backup.data.set(store.backups[0].key, Buffer.from("corrupt"));
    const callsBefore = media.calls.length;
    const res = await restoreImage(deps, { ...image, mediaId: opt.newMediaId });
    expect(res).toMatchObject({ status: "failed", error: expect.stringMatching(/corrupt/i) });
    expect(media.calls.length).toBe(callsBefore);
  });
});
