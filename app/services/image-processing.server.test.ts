import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { clampQuality, optimizeToWebp } from "./image-processing.server";

/** Photo-like image: smooth gradients plus light noise, with optional alpha. */
async function photoLike(
  format: "jpeg" | "png",
  size = 400,
  channels: 3 | 4 = 3,
): Promise<Buffer> {
  const raw = Buffer.alloc(size * size * channels);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * channels;
      const noise = ((x * 7919 + y * 104729) % 9) - 4;
      raw[o] = 128 + 100 * Math.sin(x / 17) * Math.cos(y / 23) + noise;
      raw[o + 1] = 128 + 90 * Math.sin((x + y) / 31) + noise;
      raw[o + 2] = 128 + 80 * Math.cos((x - y) / 29) + noise;
      if (channels === 4) raw[o + 3] = x < 20 ? 0 : 255;
    }
  }
  const img = sharp(raw, { raw: { width: size, height: size, channels } });
  return format === "jpeg" ? img.jpeg({ quality: 100 }).toBuffer() : img.png().toBuffer();
}

let jpeg: Buffer;
let png: Buffer;
let pngAlpha: Buffer;

beforeAll(async () => {
  jpeg = await photoLike("jpeg");
  png = await photoLike("png");
  pngAlpha = await photoLike("png", 300, 4);
});

describe("optimizeToWebp", () => {
  it("converts JPEG to a smaller WebP", async () => {
    const res = await optimizeToWebp(jpeg, { quality: 60 });
    expect(res.status).toBe("optimized");
    if (res.status !== "optimized") return;
    expect(res.optimizedBytes).toBeLessThan(res.originalBytes);
    expect(res.mimeType).toBe("image/webp");
    const meta = await sharp(res.buffer).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(400);
  });

  it("converts PNG (including alpha) to WebP", async () => {
    for (const input of [png, pngAlpha]) {
      const res = await optimizeToWebp(input, { quality: 75 });
      expect(res.status).toBe("optimized");
      if (res.status === "optimized") {
        expect((await sharp(res.buffer).metadata()).format).toBe("webp");
      }
    }
    const res = await optimizeToWebp(pngAlpha, { quality: 75 });
    if (res.status === "optimized") {
      expect((await sharp(res.buffer).metadata()).hasAlpha).toBe(true);
    }
  });

  it("lower quality produces smaller output", async () => {
    const hi = await optimizeToWebp(jpeg, { quality: 95 });
    const lo = await optimizeToWebp(jpeg, { quality: 30 });
    expect(hi.status).toBe("optimized");
    expect(lo.status).toBe("optimized");
    if (hi.status === "optimized" && lo.status === "optimized") {
      expect(lo.optimizedBytes).toBeLessThan(hi.optimizedBytes);
    }
  });

  it("supports lossless mode", async () => {
    const res = await optimizeToWebp(png, { quality: 10, lossless: true });
    expect(res.status === "optimized" || (res.status === "skipped" && res.reason === "no-savings")).toBe(true);
  });

  it("skips images that are already WebP", async () => {
    const webp = await sharp(jpeg).webp().toBuffer();
    const res = await optimizeToWebp(webp, { quality: 80, minBytes: 0 });
    expect(res).toMatchObject({ status: "skipped", reason: "already-webp" });
  });

  it("skips animated images", async () => {
    const gif = await sharp(
      Buffer.alloc(20 * 20 * 3 * 2, 128),
      { raw: { width: 20, height: 40, channels: 3, pageHeight: 20 } },
    )
      .gif()
      .toBuffer();
    const res = await optimizeToWebp(gif, { quality: 80, minBytes: 0 });
    // GIFs are not JPG/PNG so they are skipped either as animated or unsupported.
    expect(res.status).toBe("skipped");
  });

  it("skips tiny images", async () => {
    const tiny = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#f00" } })
      .png()
      .toBuffer();
    expect(await optimizeToWebp(tiny, { quality: 80 })).toMatchObject({
      status: "skipped",
      reason: "too-small",
    });
    // honours custom minBytes
    expect(await optimizeToWebp(jpeg, { quality: 80, minBytes: jpeg.length + 1 })).toMatchObject({
      status: "skipped",
      reason: "too-small",
    });
  });

  it("skips when the WebP would not be smaller", async () => {
    const lowQualityJpeg = await sharp(jpeg).jpeg({ quality: 5 }).toBuffer();
    const res = await optimizeToWebp(lowQualityJpeg, { quality: 100, minBytes: 0 });
    expect(res).toMatchObject({ status: "skipped", reason: "no-savings" });
  });

  it("returns invalid-image for garbage input instead of throwing", async () => {
    const res = await optimizeToWebp(Buffer.from("definitely not an image"), { quality: 80, minBytes: 0 });
    expect(res).toMatchObject({ status: "skipped", reason: "invalid-image" });
  });

  it("downsizes when maxDimension is set", async () => {
    const res = await optimizeToWebp(jpeg, { quality: 70, maxDimension: 200 });
    expect(res.status).toBe("optimized");
    if (res.status === "optimized") {
      expect(Math.max(res.width, res.height)).toBe(200);
    }
  });
});

describe("clampQuality", () => {
  it("clamps and rounds", () => {
    expect(clampQuality(0)).toBe(1);
    expect(clampQuality(250)).toBe(100);
    expect(clampQuality(79.6)).toBe(80);
    expect(clampQuality(Number.NaN)).toBe(80);
  });
});
