import { describe, expect, it } from "vitest";
import { auditImage, collectAudit, estimateSecondsSaved, isMessyFilename, summarize } from "./audit";
import { isPasswordPage, parsePsi, psiRequestUrl, scoreTone } from "./pagespeed";

const base = { productId: "p1", productTitle: "Mug", mediaId: "m1", alt: "Blue mug", width: 800, fileSize: 50_000, mimeType: "image/webp", url: "https://cdn.shopify.com/s/files/blue-mug.webp?v=1" };

describe("isMessyFilename", () => {
  it.each(["IMG_1234.jpg", "DSC00042.png", "PXL_20240101_123456.jpg", "3f9a8b7c6d5e4f3a2b1c.jpg", "12345678.png",
    "550e8400-e29b-41d4-a716-446655440000.jpg", "Screenshot 2024-01-01 at 10.00.00.png", `${"a".repeat(70)}.jpg`])("flags %s", (f) => {
    expect(isMessyFilename(f)).toBe(true);
  });
  it.each(["blue-ceramic-mug.jpg", "snowboard-hydrogen-front.webp", "mug_2.png"])("accepts %s", (f) => {
    expect(isMessyFilename(f)).toBe(false);
  });
});

describe("auditImage", () => {
  it("clean image has no issues", () => {
    expect(auditImage(base).issues).toEqual([]);
  });
  it("flags oversized, non-WebP, missing alt and messy filename", () => {
    const r = auditImage({ ...base, fileSize: 900_000, mimeType: "image/png", alt: " ", url: "https://cdn.shopify.com/IMG_9999.png" });
    expect(r.issues.sort()).toEqual(["messy-filename", "missing-alt", "not-webp", "oversized"]);
    expect(r.filename).toBe("IMG_9999.png");
  });
  it("flags very wide images even when size is unknown", () => {
    expect(auditImage({ ...base, fileSize: null, width: 4000 }).issues).toContain("oversized");
  });
  it("summarizes counts", () => {
    const rows = [auditImage(base), auditImage({ ...base, alt: null }), auditImage({ ...base, alt: null, mimeType: "image/jpeg" })];
    expect(summarize(rows, 3)).toMatchObject({ images: 3, flagged: 2, "missing-alt": 2, "not-webp": 1, oversized: 0 });
  });
  it("collectAudit walks every page and keeps only flagged rows", async () => {
    async function* pages() {
      yield [base, { ...base, mediaId: "m2", alt: null }];
      yield [{ ...base, productId: "p2", mediaId: "m3", mimeType: "image/png" }];
    }
    const res = await collectAudit(pages());
    expect(res).toMatchObject({ imageCount: 3, productCount: 2, totalBytes: 150_000 });
    expect(res.rows.map((r) => r.mediaId)).toEqual(["m2", "m3"]);
  });
});

describe("load-time estimate", () => {
  it("uses 9 Mbps 4G", () => {
    expect(estimateSecondsSaved(1_125_000)).toBe(1);
    expect(estimateSecondsSaved(0)).toBe(0);
  });
});

describe("PageSpeed parsing", () => {
  const psi = (finalUrl: string) => ({
    lighthouseResult: {
      finalDisplayedUrl: finalUrl,
      categories: { performance: { score: 0.734 } },
      audits: {
        "largest-contentful-paint": { numericValue: 4123.4 },
        "first-contentful-paint": { numericValue: 1800.2 },
        "total-blocking-time": { numericValue: 310 },
        "cumulative-layout-shift": { numericValue: 0.04567 },
        "speed-index": { numericValue: 3900 },
      },
    },
  });
  it("extracts score and metrics", () => {
    expect(parsePsi(psi("https://shop.example/"))).toEqual({
      score: 73, lcpMs: 4123, fcpMs: 1800, tbtMs: 310, cls: 0.046, speedIndexMs: 3900,
      finalUrl: "https://shop.example/", passwordProtected: false,
    });
  });
  it("detects the storefront password page", () => {
    expect(parsePsi(psi("https://dev.myshopify.com/password")).passwordProtected).toBe(true);
    expect(isPasswordPage("https://x.myshopify.com/products/password-safe")).toBe(false);
  });
  it("throws on a response without Lighthouse data", () => {
    expect(() => parsePsi({ error: {} })).toThrow();
  });
  it("builds a mobile request with optional key", () => {
    const u = new URL(psiRequestUrl("https://a.com", "K"));
    expect(u.searchParams.get("strategy")).toBe("mobile");
    expect(u.searchParams.get("key")).toBe("K");
    expect(new URL(psiRequestUrl("https://a.com")).searchParams.has("key")).toBe(false);
  });
  it("tones scores like Lighthouse", () => {
    expect([scoreTone(95), scoreTone(60), scoreTone(20), scoreTone(null)]).toEqual(["success", "warning", "critical", "neutral"]);
  });
});
