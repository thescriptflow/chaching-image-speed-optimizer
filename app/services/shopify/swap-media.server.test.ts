import { describe, expect, it } from "vitest";
import { FakeMediaGateway } from "./fake-gateway";
import { SwapError, swapProductMedia } from "./swap-media.server";

const OLD = "gid://shopify/MediaImage/1";
const OTHER = "gid://shopify/MediaImage/2";
const args = {
  productId: "gid://shopify/Product/1",
  oldMediaId: OLD,
  data: Buffer.from("webp-bytes"),
  filename: "mug-1.webp",
  mimeType: "image/webp",
  alt: "A mug",
  sleep: async () => undefined,
};

function setup() {
  return new FakeMediaGateway([OTHER, OLD], [
    { variantId: "v1", mediaId: OLD },
    { variantId: "v2", mediaId: OTHER },
  ]);
}

describe("swapProductMedia", () => {
  it("replaces in place: same position, variants moved, old detached last", async () => {
    const gw = setup();
    const res = await swapProductMedia(gw, args);
    expect(gw.productMedia).toEqual([OTHER, res.newMediaId]);
    expect(gw.variants).toEqual([
      { variantId: "v1", mediaId: res.newMediaId },
      { variantId: "v2", mediaId: OTHER },
    ]);
    expect(gw.files.get(res.newMediaId)).toMatchObject({ filename: "mug-1.webp", alt: "A mug" });
    expect(res.warnings).toEqual([]);
    // The old media is detached strictly after everything else succeeded.
    expect(gw.calls.at(-1)).toBe(`detach:${OLD}`);
    expect(gw.calls.indexOf("variant")).toBeLessThan(gw.calls.indexOf(`detach:${OLD}`));
  });

  it("touches nothing on the product when the upload fails", async () => {
    const gw = setup();
    gw.failAt = "create";
    await expect(swapProductMedia(gw, args)).rejects.toMatchObject({ name: "SwapError", rolledBack: true });
    expect(gw.productMedia).toEqual([OTHER, OLD]);
    expect(gw.calls).not.toContain("attach");
  });

  it("verify step rejects a file whose stored size differs, before touching the product", async () => {
    const gw = setup();
    gw.readyOverride = { fileSize: 5 };
    const err = await swapProductMedia(gw, args).catch((e) => e);
    expect(err).toBeInstanceOf(SwapError);
    expect(err.message).toMatch(/size/);
    expect(gw.productMedia).toEqual([OTHER, OLD]);
    expect(gw.calls).not.toContain("attach");
  });

  it("verify step rejects mismatching dimensions", async () => {
    const gw = setup();
    gw.readyOverride = { width: 100, height: 100 };
    await expect(swapProductMedia(gw, { ...args, expectedWidth: 999 })).rejects.toThrow(/width/);
    expect(gw.productMedia).toEqual([OTHER, OLD]);
  });

  it("rolls back (detaches new, restores variants) if a variant update fails", async () => {
    const gw = setup();
    gw.failAt = "variant";
    await expect(swapProductMedia(gw, args)).rejects.toMatchObject({ rolledBack: true });
    expect(gw.productMedia).toEqual([OTHER, OLD]);
    expect(gw.variants[0].mediaId).toBe(OLD);
    // The original was never detached.
    expect(gw.calls).not.toContain(`detach:${OLD}`);
  });

  it("original is never detached if attach fails", async () => {
    const gw = setup();
    gw.failAt = "attach";
    await expect(swapProductMedia(gw, args)).rejects.toThrow(/rolled back/);
    expect(gw.productMedia).toEqual([OTHER, OLD]);
  });

  it("treats a reorder failure as a warning, not an error", async () => {
    const gw = setup();
    gw.failAt = "move";
    const res = await swapProductMedia(gw, args);
    expect(res.warnings[0]).toMatch(/position/);
    expect(gw.productMedia).toContain(res.newMediaId);
  });

  it("warns when the old image cannot be detached but keeps the new one live", async () => {
    const gw = setup();
    gw.failAt = `detach:${OLD}`;
    const res = await swapProductMedia(gw, args);
    expect(res.warnings[0]).toMatch(/old image is still/);
    expect(gw.productMedia).toContain(res.newMediaId);
    expect(gw.productMedia).toContain(OLD);
  });

  it("refuses when the original is no longer on the product", async () => {
    const gw = new FakeMediaGateway([OTHER]);
    await expect(swapProductMedia(gw, args)).rejects.toThrow(/no longer attached/);
    expect(gw.uploads).toHaveLength(0);
  });
});
