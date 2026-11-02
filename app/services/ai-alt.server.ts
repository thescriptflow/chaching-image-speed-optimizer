import db from "../db.server";
import {
  AI_ALT_BATCH,
  AI_ALT_CREDITS,
  AI_ALT_DELAY_MS,
  AiRateLimitError,
  describeGeminiError,
  geminiEndpoint,
  geminiRequestBody,
  isGeminiAuthError,
  parseGeminiAlt,
  pickAiProvider,
  sizedImageUrl,
  withAiRetry,
  type AiProvider,
  describeOpenAiError,
  openAiRequestBody,
  parseOpenAiAlt,
  type AltContext,
} from "../lib/ai-alt";
import { filenameOf, isMessyFilename, isWeakAlt } from "../lib/audit";
import { seoFilenameFromText, uniqueName } from "../lib/audit-fix";
import { CREDIT_REASON } from "../lib/constants";
import { describeError } from "../lib/errors";
import { renderAltText } from "../lib/templates";
import { envValue } from "./env-key.server";
import type { AdminClient } from "./shopify/graphql";
import { GraphqlMediaGateway } from "./shopify/media-gateway.server";
import { getProductImages } from "./shopify/products.server";
import { getCreditBalance, getSettings, spendCreditsOnce } from "./store.server";

export function envOpenAiKey() {
  return envValue("OPENAI_API_KEY");
}


export async function generateAltWithOpenAi(
  apiKey: string,
  imageUrl: string,
  ctx: AltContext,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(openAiRequestBody(imageUrl, ctx)),
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (body as { error?: { message?: string } } | null)?.error?.message;
    if (res.status === 429 && !/quota/i.test(msg ?? "")) throw new AiRateLimitError(describeOpenAiError(429, msg));
    throw new Error(describeOpenAiError(res.status, msg));
  }
  return parseOpenAiAlt(body);
}

export function envGeminiKey() {
  return envValue("GEMINI_API_KEY");
}

export type ResolvedProvider = ReturnType<typeof pickAiProvider>;

/** Gemini (shop key, then GEMINI_API_KEY) first, then OpenAI, else template. */
export async function resolveAiProvider(shop: string): Promise<ResolvedProvider> {
  const s = await getSettings(shop);
  return pickAiProvider({ geminiShop: s.geminiApiKey, geminiEnv: envGeminiKey(), openaiShop: s.openaiApiKey, openaiEnv: envOpenAiKey() });
}

/** Download the Shopify CDN image already resized to 512px and return base64. */
export async function fetchImageBase64(imageUrl: string, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(sizedImageUrl(imageUrl, 512), { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Could not download the image (HTTP ${res.status})`);
  let mimeType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!/^image\/(png|jpeg|webp|heic|heif)$/.test(mimeType)) mimeType = mimeType.startsWith("image/") ? mimeType : "image/jpeg";
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error("Image too large to send to Gemini");
  return { data: buf.toString("base64"), mimeType };
}

export async function generateAltWithGemini(
  apiKey: string,
  imageUrl: string,
  ctx: AltContext,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const img = await fetchImageBase64(imageUrl, fetchImpl);
  const key = apiKey.trim();
  const payload = JSON.stringify(geminiRequestBody(img.data, img.mimeType, ctx));
  // Google's docs: send the key in the x-goog-api-key header (works for AIza and AQ. keys).
  // Never send Authorization: Bearer with it. On an auth error, retry once with ?key=.
  let res = await fetchImpl(geminiEndpoint(), {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: payload,
    signal: AbortSignal.timeout(60_000),
  });
  let body = await res.json().catch(() => null);
  if (!res.ok && isGeminiAuthError(res.status, (body as { error?: { message?: string } } | null)?.error?.message)) {
    console.warn(`[ai-alt] Gemini rejected header auth (HTTP ${res.status}); retrying with ?key=`);
    res = await fetchImpl(`${geminiEndpoint()}?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal: AbortSignal.timeout(60_000),
    });
    body = await res.json().catch(() => null);
  }
  if (!res.ok) throw describeGeminiError(res.status, body);
  return parseGeminiAlt(body);
}

export async function generateAlt(
  provider: { provider: AiProvider; key: string },
  imageUrl: string,
  ctx: AltContext,
): Promise<string> {
  return withAiRetry(() =>
    provider.provider === "gemini"
      ? generateAltWithGemini(provider.key, imageUrl, ctx)
      : generateAltWithOpenAi(provider.key, imageUrl, ctx),
  );
}

export const ALT_STATUS = {
  GENERATING: "generating",
  PENDING: "pending",
  SAVED: "saved",
  DISCARDED: "discarded",
  FAILED: "failed",
} as const;

export interface AltGenerationDeps {
  generate: typeof generateAlt;
  charge: typeof spendCreditsOnce;
}

const defaultDeps: AltGenerationDeps = { generate: generateAlt, charge: spendCreditsOnce };

/**
 * Generate one suggestion: charge only after a successful generation, once per
 * suggestion (refKey ai-alt:<id>). Failures cost nothing.
 */
export async function processSuggestion(
  shop: string,
  id: string,
  provider: { provider: AiProvider; key: string },
  ctx: AltContext,
  deps: AltGenerationDeps = defaultDeps,
): Promise<"ok" | "failed" | "rate-limited" | "skipped"> {
  const row = await db.altSuggestion.findUnique({ where: { id } });
  if (!row || row.status !== ALT_STATUS.GENERATING) return "skipped";
  if ((await getCreditBalance(shop)) < AI_ALT_CREDITS) {
    await db.altSuggestion.update({ where: { id }, data: { status: ALT_STATUS.FAILED, error: "Out of credits" } });
    return "failed";
  }
  try {
    const alt = await deps.generate(provider, row.imageUrl, ctx);
    const charged = await deps.charge({ shop, refKey: `ai-alt:${id}`, reason: CREDIT_REASON.AI_ALT, amount: AI_ALT_CREDITS });
    if (!charged) {
      const already = await db.creditLedger.findUnique({ where: { refKey: `ai-alt:${id}` } });
      if (!already) {
        await db.altSuggestion.update({ where: { id }, data: { status: ALT_STATUS.FAILED, error: "Out of credits" } });
        return "failed";
      }
    }
    await db.altSuggestion.update({ where: { id }, data: { status: ALT_STATUS.PENDING, newAlt: alt, charged: AI_ALT_CREDITS, error: null } });
    return "ok";
  } catch (err) {
    console.warn(`[ai-alt] ${shop} ${provider.provider} generation failed for ${row.mediaId}:`, describeError(err));
    await db.altSuggestion.update({ where: { id }, data: { status: ALT_STATUS.FAILED, error: describeError(err) } });
    return err instanceof AiRateLimitError ? "rate-limited" : "failed";
  }
}

/**
 * Create alt suggestions for images of the given products that have missing
 * or weak alt text (or all images when `includeGood`). With an OpenAI key they
 * are generated by AI in the background (1 credit each); without a key the
 * alt template is used (free). Nothing is saved to Shopify until reviewed.
 */
export async function startAltGeneration(args: {
  shop: string;
  admin: AdminClient;
  productIds: string[];
  mediaIds?: string[];
  includeGood?: boolean;
  deps?: AltGenerationDeps;
  delayMs?: number;
}) {
  const { shop, admin } = args;
  const settings = await getSettings(shop);
  const ai = pickAiProvider({
    geminiShop: settings.geminiApiKey, geminiEnv: envGeminiKey(), openaiShop: settings.openaiApiKey, openaiEnv: envOpenAiKey(),
  });
  const images = await getProductImages(admin, args.productIds.slice(0, 250));
  const only = args.mediaIds?.length ? new Set(args.mediaIds) : null;
  const open = await db.altSuggestion.findMany({
    where: { shop, status: { in: [ALT_STATUS.GENERATING, ALT_STATUS.PENDING] } },
    select: { mediaId: true },
  });
  const busy = new Set(open.map((o) => o.mediaId));
  const counters = new Map<string, number>();
  const candidates = images
    .map((img) => {
      const n = (counters.get(img.productId) ?? 0) + 1;
      counters.set(img.productId, n);
      return { img, index: n };
    })
    .filter(({ img }) => (!only || only.has(img.mediaId)) && !busy.has(img.mediaId))
    .filter(({ img }) => args.includeGood || !img.alt?.trim() || isWeakAlt(img.alt));

  if (candidates.length === 0) {
    return { mode: ai.provider === "none" ? "template" : "ai", created: 0, skippedForCredits: 0, alreadyQueued: busy.size > 0 } as const;
  }

  if (ai.provider === "none") {
    for (const { img, index } of candidates.slice(0, 250)) {
      const ctx = { product_title: img.productTitle, vendor: img.vendor, product_type: img.productType, index };
      const alt = renderAltText(settings.altTemplate, ctx).trim() || img.productTitle;
      await db.altSuggestion.create({
        data: {
          shop, mediaId: img.mediaId, productId: img.productId, productTitle: img.productTitle, imageUrl: img.url,
          oldAlt: img.alt ?? "", newAlt: alt, source: "template", status: ALT_STATUS.PENDING,
        },
      });
    }
    return { mode: "template", created: Math.min(candidates.length, 250), skippedForCredits: 0, alreadyQueued: false } as const;
  }

  const credits = await getCreditBalance(shop);
  const take = Math.max(0, Math.min(AI_ALT_BATCH, Math.floor(credits / AI_ALT_CREDITS), candidates.length));
  const chosen = candidates.slice(0, take);
  const rows = [];
  for (const { img } of chosen) {
    rows.push({
      row: await db.altSuggestion.create({
        data: {
          shop, mediaId: img.mediaId, productId: img.productId, productTitle: img.productTitle, imageUrl: img.url,
          oldAlt: img.alt ?? "", source: ai.provider, status: ALT_STATUS.GENERATING,
        },
      }),
      ctx: { productTitle: img.productTitle, vendor: img.vendor, productType: img.productType },
    });
  }
  console.log(`[ai-alt] ${shop} generating ${rows.length} alt text(s) with ${ai.provider} (key: ${ai.source})`);
  // One image at a time with a short pause: free tiers allow only a few requests per minute.
  void (async () => {
    for (let i = 0; i < rows.length; i++) {
      const next = rows[i];
      const r = await processSuggestion(shop, next.row.id, ai, next.ctx, args.deps).catch((err) => {
        console.error("[ai-alt] unexpected error", err);
        return "failed" as const;
      });
      if (r === "rate-limited") {
        // Retries already waited; stop hammering the API and free the remaining rows (no charge).
        const rest = rows.slice(i + 1).map((x) => x.row.id);
        await db.altSuggestion.updateMany({
          where: { id: { in: rest }, status: ALT_STATUS.GENERATING },
          data: { status: ALT_STATUS.FAILED, error: "Stopped: AI rate limit reached. Try again later." },
        });
        break;
      }
      if (i < rows.length - 1) await new Promise((res) => setTimeout(res, args.delayMs ?? AI_ALT_DELAY_MS));
    }
    console.log(`[ai-alt] ${shop} generation finished`);
  })();
  return {
    mode: "ai",
    created: rows.length,
    skippedForCredits: Math.min(candidates.length, AI_ALT_BATCH) - rows.length,
    remaining: Math.max(0, candidates.length - AI_ALT_BATCH),
    alreadyQueued: false,
  } as const;
}

/** Save reviewed alt texts to Shopify (fileUpdate). Returns per-item results. */
export async function saveSuggestions(
  shop: string,
  admin: AdminClient | null,
  items: Array<{ id: string; alt: string }>,
  opts: { renameMessy?: boolean; gateway?: Pick<GraphqlMediaGateway, "updateMetadata"> } = {},
) {
  const gateway = opts.gateway ?? new GraphqlMediaGateway(admin as AdminClient);
  const perProduct = new Map<string, number>();
  const used = new Set<string>();
  const renamed: Array<{ from: string; to: string }> = [];
  const renameErrors: string[] = [];
  const rows = await db.altSuggestion.findMany({
    where: { shop, id: { in: items.map((i) => i.id) }, status: ALT_STATUS.PENDING },
  });
  const altById = new Map(items.map((i) => [i.id, i.alt.replace(/\s+/g, " ").trim().slice(0, 512)]));
  let saved = 0;
  const errors: string[] = [];
  const productIds = new Set<string>();
  for (const row of rows) {
    const alt = altById.get(row.id) || row.newAlt;
    if (!alt) continue;
    // Free bonus: messy filenames (IMG_1234, images_1_<uuid>...) get an SEO name from the new alt.
    const current = filenameOf(row.imageUrl);
    let filename: string | undefined;
    if (opts.renameMessy !== false && isMessyFilename(current)) {
      const idx = (perProduct.get(row.productId) ?? 0) + 1;
      perProduct.set(row.productId, idx);
      const name = seoFilenameFromText(alt, idx, current);
      if (name) filename = uniqueName(name, used);
    }
    try {
      try {
        await gateway.updateMetadata(row.mediaId, filename ? { alt, filename } : { alt });
        if (filename) renamed.push({ from: current, to: filename });
      } catch (err) {
        if (!filename) throw err;
        // Rename refused: still save the alt text, report the rename problem.
        await gateway.updateMetadata(row.mediaId, { alt });
        renameErrors.push(`${current}: ${describeError(err)}`);
      }
      await db.altSuggestion.update({ where: { id: row.id }, data: { status: ALT_STATUS.SAVED, newAlt: alt } });
      productIds.add(row.productId);
      saved++;
    } catch (err) {
      errors.push(`${row.productTitle}: ${describeError(err)}`);
    }
  }
  if (saved > 0) {
    await db.shopSettings
      .updateMany({ where: { shop }, data: { altWrittenCount: { increment: saved }, renamedCount: { increment: renamed.length } } })
      .catch(() => undefined);
    await db.shopSettings.updateMany({ where: { shop, onboardingFixedAt: null }, data: { onboardingFixedAt: new Date() } }).catch(() => undefined);
  }
  return { saved, errors, productIds: [...productIds], renamed, renameErrors };
}

export async function discardSuggestions(shop: string, ids: string[]) {
  const r = await db.altSuggestion.updateMany({
    where: { shop, id: { in: ids }, status: { in: [ALT_STATUS.PENDING, ALT_STATUS.FAILED] } },
    data: { status: ALT_STATUS.DISCARDED },
  });
  return r.count;
}

export async function listOpenSuggestions(shop: string) {
  return db.altSuggestion.findMany({
    where: {
      shop,
      OR: [
        { status: { in: [ALT_STATUS.GENERATING, ALT_STATUS.PENDING] } },
        { status: ALT_STATUS.FAILED, updatedAt: { gt: new Date(Date.now() - 24 * 3600_000) } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: 300,
  });
}
