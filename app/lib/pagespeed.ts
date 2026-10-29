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
