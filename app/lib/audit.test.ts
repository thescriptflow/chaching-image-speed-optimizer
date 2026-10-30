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

import { planFix } from "./audit-fix";
import { maskKey, pickPsiKey, PsiRateLimitError, readDotenvValue, withPsiRetry } from "./pagespeed";

describe("planFix", () => {
  const base = { productId: "p1", productTitle: "Blue Mug", vendor: "Acme", productType: "Kitchen", width: 800, fileSize: 50_000 };
  const t = { altTemplate: "{product_title} - {vendor}", filenameTemplate: "{product_title}-{index}" };
  it("fixes alt and filename of WebP images for free, sends non-WebP to conversion", () => {
    const plan = planFix(
      [
        { ...base, index: 1, mediaId: "m1", url: "https://cdn/x/IMG_1234.webp?v=1", alt: null, mimeType: "image/webp" },
        { ...base, index: 2, mediaId: "m2", url: "https://cdn/x/blue-mug.png", alt: "ok", mimeType: "image/png" },
      ],
      t,
    );
    expect(plan.metadata).toEqual([{ mediaId: "m1", productId: "p1", alt: "Blue Mug - Acme", filename: "blue-mug-1.webp" }]);
    expect(plan.convert.map((c) => c.mediaId)).toEqual(["m2"]);
  });
  it("returns nothing for a clean image", () => {
    const plan = planFix([{ ...base, index: 1, mediaId: "m1", url: "https://cdn/blue-mug.webp", alt: "Blue mug", mimeType: "image/webp" }], t);
    expect(plan).toEqual({ metadata: [], convert: [] });
  });
  it("dedupes filenames", () => {
    const plan = planFix(
      [
        { ...base, index: 1, mediaId: "m1", url: "https://cdn/IMG_1.webp", alt: "a", mimeType: "image/webp" },
        { ...base, index: 1, mediaId: "m2", url: "https://cdn/IMG_2.webp", alt: "a", mimeType: "image/webp" },
      ],
      { ...t, filenameTemplate: "{product_title}" },
    );
    expect(plan.metadata.map((m) => m.filename)).toEqual(["blue-mug.webp", "blue-mug-2.webp"]);
  });
});

describe("pagespeed key helpers", () => {
  it("reads .env values", () => {
    expect(readDotenvValue('A=1\nPAGESPEED_API_KEY="AIzaXYZ"\n', "PAGESPEED_API_KEY")).toBe("AIzaXYZ");
    expect(readDotenvValue("export PAGESPEED_API_KEY=abc # c\r\n", "PAGESPEED_API_KEY")).toBe("abc");
    expect(readDotenvValue("PAGESPEED_API_KEY=\n", "PAGESPEED_API_KEY")).toBeUndefined();
  });
  it("prefers the shop key", () => {
    expect(pickPsiKey(" s ", "e")).toEqual({ key: "s", source: "shop" });
    expect(pickPsiKey("", "e")).toEqual({ key: "e", source: "env" });
    expect(pickPsiKey("", undefined)).toEqual({ source: "none" });
    expect(maskKey("AIzaSyABCDEFGHIJ")).toBe("AIza…GHIJ");
  });
  it("retries rate limits then gives up", async () => {
    let n = 0;
    const sleep = async () => undefined;
    await expect(withPsiRetry(async () => { n++; throw new PsiRateLimitError(); }, [1, 1], sleep)).rejects.toBeInstanceOf(PsiRateLimitError);
    expect(n).toBe(3);
    n = 0;
    expect(await withPsiRetry(async () => { if (++n < 2) throw new PsiRateLimitError(); return "ok"; }, [1], sleep)).toBe("ok");
  });
});

import { buildAltPrompt, cleanAltText, describeOpenAiError, openAiRequestBody, parseOpenAiAlt } from "./ai-alt";
import { isWeakAlt } from "./audit";

describe("AI alt text helpers", () => {
  it("cleans model output", () => {
    expect(cleanAltText('"Image of a blue ceramic mug on a table."')).toBe("A blue ceramic mug on a table");
    expect(cleanAltText("Alt text: photo of red sneakers")).toBe("Red sneakers");
    const long = cleanAltText("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(125);
    expect(long.endsWith(" ")).toBe(false);
  });
  it("parses the OpenAI response", () => {
    expect(parseOpenAiAlt({ choices: [{ message: { content: " Blue mug " } }] })).toBe("Blue mug");
    expect(() => parseOpenAiAlt({ choices: [] })).toThrow();
  });
  it("builds a vision request with context", () => {
    const body = openAiRequestBody("https://cdn/x.jpg?v=1", { productTitle: "Blue Mug", vendor: "Acme" });
    expect(body.model).toBe("gpt-4o-mini");
    expect(JSON.stringify(body)).toContain("https://cdn/x.jpg?v=1&width=512");
    expect(buildAltPrompt({ productTitle: "Blue Mug", vendor: "Acme" })).toMatch(/Blue Mug.*Acme.*125/);
    expect(describeOpenAiError(401)).toMatch(/not valid/);
  });
  it("detects weak alt text", () => {
    for (const a of ["img", "Image", "photo 2", "IMG_1234.jpg", "Image of a mug", "product"]) expect(isWeakAlt(a)).toBe(true);
    for (const a of ["", null, "Blue mug", "Blue ceramic mug - Acme"]) expect(isWeakAlt(a)).toBe(false);
    expect(auditImage({ ...base, alt: "image" }).issues).toContain("weak-alt");
  });
});

import {
  AiRateLimitError, describeGeminiError, geminiEndpoint, geminiRequestBody, parseGeminiAlt, parseRetryDelay, pickAiProvider, withAiRetry,
} from "./ai-alt";

describe("Gemini helpers", () => {
  it("builds an inline-image request", () => {
    const body = geminiRequestBody("QUJD", "image/jpeg", { productTitle: "Blue Mug", vendor: "Acme" });
    expect(body.contents[0].parts[0]).toEqual({ inline_data: { mime_type: "image/jpeg", data: "QUJD" } });
    expect(body.contents[0].parts[1].text).toContain("Blue Mug");
    expect(geminiEndpoint()).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
  });
  it("parses text and skips thought parts", () => {
    const body = { candidates: [{ content: { parts: [{ text: "thinking...", thought: true }, { text: "Image of a blue mug." }] } }] };
    expect(parseGeminiAlt(body)).toBe("A blue mug");
    expect(() => parseGeminiAlt({ promptFeedback: { blockReason: "SAFETY" } })).toThrow(/blocked/);
    expect(() => parseGeminiAlt({ candidates: [{ finishReason: "MAX_TOKENS" }] })).toThrow(/MAX_TOKENS/);
  });
  it("maps 429s to retryable errors with Google's retry hint", () => {
    const body = { error: { message: "Quota exceeded for metric generate_content_free_tier_requests per minute", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "21s" }] } };
    expect(parseRetryDelay(body)).toBe(21_000);
    const e = describeGeminiError(429, body) as AiRateLimitError;
    expect(e).toBeInstanceOf(AiRateLimitError);
    expect(e.retryAfterMs).toBe(21_000);
    expect(e.daily).toBe(false);
    expect((describeGeminiError(429, { error: { message: "requests per day" } }) as AiRateLimitError).daily).toBe(true);
    expect(describeGeminiError(400, { error: { message: "API key not valid" } }).message).toMatch(/not valid/);
  });
  it("retries rate limits with backoff, not daily limits", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => { waits.push(ms); };
    let n = 0;
    expect(await withAiRetry(async () => { if (++n < 3) throw new AiRateLimitError("x", 21_000); return "ok"; }, [10, 30_000], sleep)).toBe("ok");
    expect(waits).toEqual([21_000, 30_000]);
    n = 0;
    await expect(withAiRetry(async () => { n++; throw new AiRateLimitError("d", undefined, true); }, [1], sleep)).rejects.toThrow("d");
    expect(n).toBe(1);
  });
  it("prefers Gemini, then OpenAI, then template", () => {
    expect(pickAiProvider({ geminiEnv: "g", openaiShop: "o" })).toEqual({ provider: "gemini", key: "g", source: "env" });
    expect(pickAiProvider({ geminiShop: "gs", geminiEnv: "g" })).toMatchObject({ key: "gs", source: "shop" });
    expect(pickAiProvider({ openaiEnv: "o" })).toEqual({ provider: "openai", key: "o", source: "env" });
    expect(pickAiProvider({ geminiShop: " " })).toEqual({ provider: "none" });
  });
});

import { isPlausibleKey } from "./pagespeed";
describe("isPlausibleKey", () => {
  it("accepts any non-empty key without spaces", () => {
    for (const k of ["AQ.Ab8RN6Kx-abc_def.ghi", "AIzaSyABC", "sk-proj-x", "x"]) expect(isPlausibleKey(k)).toBe(true);
    for (const k of ["", "   ", "AQ.Ab 12"]) expect(isPlausibleKey(k)).toBe(false);
  });
});

import { seoFilenameFromText, uniqueName } from "./audit-fix";
describe("messy filename renaming", () => {
  it("treats images_1_<uuid> as messy but a clean name + Shopify uuid as clean", () => {
    expect(isMessyFilename("images_1_bd8a88fb-d210-4955-b48b-e671f3424a13.jpg")).toBe(true);
    expect(isMessyFilename("IMG_1234.JPG")).toBe(true);
    expect(isMessyFilename("img.png")).toBe(true);
    expect(isMessyFilename("image.jpg")).toBe(true);
    expect(isMessyFilename("blue-ceramic-mug_bd8a88fb-d210-4955-b48b-e671f3424a13.jpg")).toBe(false);
  });
  it("builds a slug from alt text, keeps the extension, adds an index", () => {
    expect(seoFilenameFromText("Blue ceramic coffee mug on a wooden table", 1, "images_1_bd8a88fb-d210-4955-b48b-e671f3424a13.jpeg")).toBe(
      "blue-ceramic-coffee-mug-on-a-wooden-table-1.jpeg",
    );
    const long = seoFilenameFromText("A very long description of a product photo that keeps going and going forever", 2, "x.png")!;
    expect(long.endsWith("-2.png")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(58);
    expect(seoFilenameFromText("!!!", 1, "x.jpg")).toBeNull();
  });
  it("dedupes names", () => {
    const used = new Set<string>();
    expect([uniqueName("a-1.jpg", used), uniqueName("a-1.jpg", used)]).toEqual(["a-1.jpg", "a-1-2.jpg"]);
  });
  it("planFix renames a messy file using the image's existing (AI) alt text", () => {
    const plan = planFix(
      [{ productId: "p", productTitle: "Blue Mug", mediaId: "m", url: "https://cdn/images_1_bd8a88fb-d210-4955-b48b-e671f3424a13.jpg?v=1", alt: "Blue ceramic mug with handle", width: 800, fileSize: 1000, mimeType: "image/webp", vendor: "", productType: "", index: 3 }],
      { altTemplate: "{product_title}", filenameTemplate: "{product_title}-{index}" },
    );
    expect(plan.metadata).toEqual([{ mediaId: "m", productId: "p", filename: "blue-ceramic-mug-with-handle-3.jpg" }]);
  });
});
