/** Parsing of Google PageSpeed Insights v5 responses (pure). */

export interface SpeedResult {
  score: number | null;
  lcpMs: number | null;
  fcpMs: number | null;
  tbtMs: number | null;
  cls: number | null;
  speedIndexMs: number | null;
  finalUrl: string | null;
  passwordProtected: boolean;
}

interface Psi {
  lighthouseResult?: {
    finalUrl?: string;
    finalDisplayedUrl?: string;
    categories?: { performance?: { score?: number | null } };
    audits?: Record<string, { numericValue?: number }>;
  };
}

const num = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

/** True when the scored page is Shopify's storefront password page. */
export function isPasswordPage(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return /^\/password\/?$/.test(new URL(url).pathname);
  } catch {
    return /\/password\/?(\?|$)/.test(url);
  }
}

export function parsePsi(body: unknown): SpeedResult {
  const lh = (body as Psi)?.lighthouseResult;
  if (!lh) throw new Error("PageSpeed Insights returned no Lighthouse result");
  const a = lh.audits ?? {};
  const finalUrl = lh.finalDisplayedUrl ?? lh.finalUrl ?? null;
  const rawScore = lh.categories?.performance?.score;
  const clsRaw = a["cumulative-layout-shift"]?.numericValue;
  return {
    score: typeof rawScore === "number" ? Math.round(rawScore * 100) : null,
    lcpMs: num(a["largest-contentful-paint"]?.numericValue),
    fcpMs: num(a["first-contentful-paint"]?.numericValue),
    tbtMs: num(a["total-blocking-time"]?.numericValue),
    cls: typeof clsRaw === "number" ? Math.round(clsRaw * 1000) / 1000 : null,
    speedIndexMs: num(a["speed-index"]?.numericValue),
    finalUrl,
    passwordProtected: isPasswordPage(finalUrl),
  };
}

export function psiRequestUrl(pageUrl: string, apiKey?: string | null): string {
  const u = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
  u.searchParams.set("url", pageUrl);
  u.searchParams.set("strategy", "mobile");
  u.searchParams.set("category", "performance");
  if (apiKey) u.searchParams.set("key", apiKey);
  return u.toString();
}

export function scoreTone(score: number | null | undefined): "success" | "warning" | "critical" | "neutral" {
  if (score == null) return "neutral";
  if (score >= 90) return "success";
  if (score >= 50) return "warning";
  return "critical";
}

export const PSI_KEY_URL = "https://developers.google.com/speed/docs/insights/v5/get-started";

export class PsiRateLimitError extends Error {
  constructor() {
    super("Google PageSpeed rate limit reached (no API key or the key's quota is used up).");
  }
}

/** Value of KEY in .env text (supports quotes, comments, `export`). */
export function readDotenvValue(text: string, key: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || m[1] !== key) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    return v.trim() || undefined;
  }
  return undefined;
}

/** Per-shop key wins; otherwise the app owner's env key. */
export function pickPsiKey(shopKey: string | null | undefined, envKey: string | null | undefined): { key?: string; source: "shop" | "env" | "none" } {
  if (shopKey?.trim()) return { key: shopKey.trim(), source: "shop" };
  if (envKey?.trim()) return { key: envKey.trim(), source: "env" };
  return { source: "none" };
}

/** Run a call, retrying PsiRateLimitError with backoff. */
export async function withPsiRetry<T>(fn: () => Promise<T>, delaysMs = [5_000, 15_000], sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof PsiRateLimitError) || i >= delaysMs.length) throw err;
      await sleep(delaysMs[i]);
    }
  }
}

export function maskKey(key: string): string {
  return key.length <= 8 ? "••••" : `${key.slice(0, 4)}…${key.slice(-4)}`;
}

/** Any non-empty key without whitespace (Google's AQ. auth keys contain dots; formats change). */
export function isPlausibleKey(key: string): boolean {
  const k = key.trim();
  return k.length > 0 && k.length <= 512 && !/\s/.test(k);
}
