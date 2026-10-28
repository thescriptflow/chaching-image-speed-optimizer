import { describe, expect, it } from "vitest";
import { runJob, type JobPatch } from "./job-runner.server";
import type { ImageRow, OptimizeSettings, OptimizerDeps } from "./optimizer.server";

const settings: OptimizeSettings = {
  quality: 80, lossless: false, minBytes: 0, maxDimension: 0,
  applyAltText: false, applyFilename: false, altTemplate: "", filenameTemplate: "",
};
const row = (id: string): ImageRow => ({
  id, shop: "s", productId: "p", mediaId: `m${id}`, originalMediaId: null,
  productTitle: "T", originalUrl: "https://x/a.jpg", mimeType: "image/jpeg", originalAlt: null,
});

function reporter() {
  const patches: JobPatch[] = [];
  return { patches, update: async (_id: string, p: JobPatch) => { patches.push(p); } };
}

function depsWith(opts: { credits: number; fetch: (url: string) => Promise<Buffer> }): OptimizerDeps {
  return {
    fetchBytes: opts.fetch,
    store: {
      updateImage: async () => undefined,
      recordBackup: async () => undefined,
      getLatestBackup: async () => null,
      markBackupRestored: async () => undefined,
      getCreditBalance: async () => opts.credits,
      spendCredit: async () => undefined,
      refundCredit: async () => undefined,
    },
    backup: { name: "m", put: async () => undefined, get: async () => null, exists: async () => false, delete: async () => undefined, deletePrefix: async () => 0 },
    media: {} as never,
  };
}

describe("runJob", () => {
  it("isolates per-image failures and completes", async () => {
    const r = reporter();
    const deps = depsWith({ credits: 5, fetch: async () => { throw new Error("download failed"); } });
    const summary = await runJob({
      jobId: "j", type: "optimize", deps, reporter: r, settings,
      items: [row("1"), row("2")].map((image) => ({ image, product: { vendor: "", productType: "", index: 1 } })),
    });
    expect(summary).toMatchObject({ failed: 2, succeeded: 0 });
    expect(r.patches[0]).toMatchObject({ status: "running", total: 2 });
    expect(r.patches.at(-1)).toMatchObject({ status: "completed", processed: 2, failed: 2 });
  });

  it("stops early when out of credits", async () => {
    const r = reporter();
    const deps = depsWith({ credits: 0, fetch: async () => Buffer.alloc(0) });
    const summary = await runJob({
      jobId: "j", type: "optimize", deps, reporter: r, settings,
      items: [row("1"), row("2")].map((image) => ({ image, product: { vendor: "", productType: "", index: 1 } })),
    });
    expect(summary.stoppedForCredits).toBe(true);
    expect(r.patches.at(-1)).toMatchObject({ status: "completed", processed: 0, error: "Stopped: out of credits" });
  });

  it("counts restore failures (no backup)", async () => {
    const r = reporter();
    const deps = depsWith({ credits: 1, fetch: async () => Buffer.alloc(0) });
    const summary = await runJob({
      jobId: "j", type: "restore", deps, reporter: r, settings,
      items: [{ image: row("1"), product: { vendor: "", productType: "", index: 1 } }],
    });
    expect(summary).toMatchObject({ failed: 1, succeeded: 0 });
  });
});
