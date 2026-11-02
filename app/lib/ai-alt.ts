/** AI alt text helpers (pure; no network). */

export const AI_ALT_MODEL = "gpt-4o-mini";
export const AI_ALT_MAX_CHARS = 125;
export const AI_ALT_CREDITS = 1;
/** Images per "Generate AI alt text" click. */
export const AI_ALT_BATCH = 50;
export const OPENAI_KEY_URL = "https://platform.openai.com/api-keys";

export interface AltContext {
  productTitle: string;
  vendor?: string | null;
  productType?: string | null;
}

/** Shopify CDN URL resized for the model (cheaper, faster). */
export function sizedImageUrl(url: string, width = 512): string {
  return `${url}${url.includes("?") ? "&" : "?"}width=${width}`;
}

export function buildAltPrompt(ctx: AltContext): string {
  const parts = [`Product: "${ctx.productTitle}"`];
  if (ctx.vendor) parts.push(`Brand: "${ctx.vendor}"`);
  if (ctx.productType) parts.push(`Category: "${ctx.productType}"`);
  return [
    "Write alt text for this e-commerce product image.",
    parts.join(". ") + ".",
    `Rules: describe what is visible (product, color, material, angle, setting) in one natural phrase; include the product name; max ${AI_ALT_MAX_CHARS} characters;`,
    'do not start with "image of", "photo of" or "picture of"; no quotes, emojis, hashtags or marketing claims; same language as the product title.',
    "Reply with the alt text only.",
  ].join(" ");
}

export function openAiRequestBody(imageUrl: string, ctx: AltContext) {
  return {
    model: AI_ALT_MODEL,
    max_tokens: 80,
    temperature: 0.3,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: buildAltPrompt(ctx) },
          { type: "image_url", image_url: { url: sizedImageUrl(imageUrl), detail: "low" } },
        ],
      },
    ],
  };
}

/** Normalise model output: strip quotes/prefixes, single line, <= max chars at a word boundary. */
export function cleanAltText(raw: string, max = AI_ALT_MAX_CHARS): string {
  let a = raw.replace(/\s+/g, " ").trim();
  a = a.replace(/^alt(\s*text)?\s*:\s*/i, "");
  a = a.replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "").trim();
  a = a.replace(/^(an?\s+)?(close-up\s+)?(image|photo|photograph|picture)\s+(of|showing)\s+/i, "");
  a = a.replace(/[.\s]+$/, "");
  if (a.length > max) {
    const cut = a.slice(0, max + 1);
    const sp = cut.lastIndexOf(" ");
    a = (sp > max * 0.6 ? cut.slice(0, sp) : a.slice(0, max)).replace(/[,;:\-–\s]+$/, "");
  }
  return a ? a[0].toUpperCase() + a.slice(1) : a;
}

export function parseOpenAiAlt(body: unknown): string {
  const text = (body as { choices?: Array<{ message?: { content?: string | null } }> })?.choices?.[0]?.message?.content;
  const alt = cleanAltText(text ?? "");
  if (!alt) throw new Error("The AI returned empty alt text");
  return alt;
}

export function describeOpenAiError(status: number, message?: string): string {
  if (status === 429 && /rate/i.test(message ?? "") && !/quota/i.test(message ?? "")) return `OpenAI rate limit reached${message ? `: ${message}` : ""}`;
  if (status === 401) return "Your OpenAI API key is not valid. Check it in Settings.";
  if (status === 429) return `OpenAI refused the request (rate limit or no credit on your OpenAI account)${message ? `: ${message}` : ""}`;
  if (status === 400 && /image/i.test(message ?? "")) return `OpenAI could not read this image${message ? `: ${message}` : ""}`;
  return `OpenAI error (HTTP ${status})${message ? `: ${message}` : ""}`;
}

// ---------------------------------------------------------------------------
// Google Gemini (primary provider; free tier)
// ---------------------------------------------------------------------------

/** Current free-tier multimodal model recommended by Google for new projects (Oct 2026). */
export const GEMINI_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";
/** Pause between images to stay under free-tier requests-per-minute limits. */
export const AI_ALT_DELAY_MS = 4_500;

export type AiProvider = "gemini" | "openai";

/** Auth errors where trying the other way of sending the key is worthwhile. */
export function isGeminiAuthError(status: number, message = ""): boolean {
  return status === 401 || status === 403 || (status === 400 && /api[ _]?key|credential|ACCESS_TOKEN_TYPE/i.test(message));
}

export function geminiEndpoint(model = GEMINI_MODEL): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

export function geminiRequestBody(imageBase64: string, mimeType: string, ctx: AltContext) {
  return {
    contents: [
      {
        role: "user",
        parts: [{ inline_data: { mime_type: mimeType, data: imageBase64 } }, { text: buildAltPrompt(ctx) }],
      },
    ],
    // Thinking tokens count toward output, so leave room beyond the ~40-token answer.
    generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
  };
}

export function parseGeminiAlt(body: unknown): string {
  const b = body as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
    promptFeedback?: { blockReason?: string };
  };
  if (b?.promptFeedback?.blockReason) throw new Error(`Gemini blocked this image (${b.promptFeedback.blockReason})`);
  const parts = b?.candidates?.[0]?.content?.parts ?? [];
  const text = parts.filter((p) => !p.thought && p.text).map((p) => p.text).join(" ");
  const alt = cleanAltText(text);
  if (!alt) throw new Error(`Gemini returned no alt text${b?.candidates?.[0]?.finishReason ? ` (${b.candidates[0].finishReason})` : ""}`);
  return alt;
}

/** Rate-limit error that may be retried; `retryAfterMs` comes from Google's RetryInfo when present. */
export class AiRateLimitError extends Error {
  constructor(message: string, public retryAfterMs?: number, public daily = false) {
    super(message);
  }
}

/** Parse a "30s" / "1.5s" duration. */
export function parseRetryDelay(body: unknown): number | undefined {
  const details = (body as { error?: { details?: Array<{ "@type"?: string; retryDelay?: string }> } })?.error?.details ?? [];
  const d = details.find((x) => x["@type"]?.includes("RetryInfo"))?.retryDelay;
  const m = d?.match(/^([\d.]+)s$/);
  return m ? Math.round(parseFloat(m[1]) * 1000) : undefined;
}

export function describeGeminiError(status: number, body: unknown): Error {
  const message = (body as { error?: { message?: string } } | null)?.error?.message ?? "";
  if (status === 429) {
    const daily = /per day|PerDay/i.test(message);
    return new AiRateLimitError(
      daily
        ? "Gemini free-tier daily limit reached. Try again tomorrow (resets at midnight Pacific time)."
        : "Gemini free-tier rate limit reached. Try again in a minute.",
      parseRetryDelay(body),
      daily,
    );
  }
  if (status === 401 || status === 403 || (status === 400 && /api[ _]?key/i.test(message))) {
    return new Error(
      `Google rejected the Gemini API key (HTTP ${status})${message ? `: ${message}` : ""}. Paste the whole key from aistudio.google.com/apikey in Settings, including "AQ." at the start.`,
    );
  }
  if (status === 404) return new Error(`Gemini model ${GEMINI_MODEL} is not available for this key${message ? `: ${message}` : ""}`);
  return new Error(`Gemini error (HTTP ${status})${message ? `: ${message}` : ""}`);
}

/** Retry rate-limit errors with backoff (uses the server's retry hint when given, capped at 60s). */
export async function withAiRetry<T>(
  fn: () => Promise<T>,
  delaysMs = [10_000, 30_000],
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof AiRateLimitError) || err.daily || i >= delaysMs.length) throw err;
      await sleep(Math.min(60_000, Math.max(delaysMs[i], err.retryAfterMs ?? 0)));
    }
  }
}

/** Gemini key first, then OpenAI, else none (template). */
export function pickAiProvider(keys: {
  geminiShop?: string | null;
  geminiEnv?: string | null;
  openaiShop?: string | null;
  openaiEnv?: string | null;
}): { provider: AiProvider; key: string; source: "shop" | "env" } | { provider: "none" } {
  const order: Array<[AiProvider, "shop" | "env", string | null | undefined]> = [
    ["gemini", "shop", keys.geminiShop],
    ["gemini", "env", keys.geminiEnv],
    ["openai", "shop", keys.openaiShop],
    ["openai", "env", keys.openaiEnv],
  ];
  for (const [provider, source, key] of order) if (key?.trim()) return { provider, key: key.trim(), source };
  return { provider: "none" };
}
