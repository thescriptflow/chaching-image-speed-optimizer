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
  if (status === 401) return "Your OpenAI API key is not valid. Check it in Settings.";
  if (status === 429) return `OpenAI refused the request (rate limit or no credit on your OpenAI account)${message ? `: ${message}` : ""}`;
  if (status === 400 && /image/i.test(message ?? "")) return `OpenAI could not read this image${message ? `: ${message}` : ""}`;
  return `OpenAI error (HTTP ${status})${message ? `: ${message}` : ""}`;
}
