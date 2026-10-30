/** Store health score (0-100) from the latest image audit and, if present, the PageSpeed score. Pure. */
import type { AuditSummary } from "./audit";

/** Max points each issue can take off when it affects every image. Sums to 100. */
export const HEALTH_WEIGHTS = {
  oversized: 30,
  "not-webp": 25,
  "missing-alt": 20,
  "messy-filename": 15,
  "weak-alt": 10,
} as const;

/** Share of the final score taken by PageSpeed when a score exists. */
export const PSI_WEIGHT = 0.3;

export type HealthTone = "success" | "warning" | "critical";

export interface HealthScore {
  score: number;
  imageScore: number;
  psiScore: number | null;
  tone: HealthTone;
  label: string;
  /** Points lost per issue, largest first. */
  penalties: Array<{ issue: keyof typeof HEALTH_WEIGHTS; count: number; points: number }>;
}

export function healthTone(score: number): HealthTone {
  return score >= 80 ? "success" : score >= 50 ? "warning" : "critical";
}

export function healthLabel(score: number): string {
  if (score >= 90) return "Excellent";
  if (score >= 80) return "Good";
  if (score >= 50) return "Needs work";
  return "Poor";
}

export function computeHealthScore(summary: Partial<AuditSummary> | null | undefined, psiScore?: number | null): HealthScore | null {
  const images = summary?.images ?? 0;
  const psi = psiScore == null || !Number.isFinite(psiScore) ? null : Math.max(0, Math.min(100, psiScore));
  if (!summary || images <= 0) {
    if (psi == null) return null;
    return { score: Math.round(psi), imageScore: 100, psiScore: psi, tone: healthTone(psi), label: healthLabel(psi), penalties: [] };
  }
  const penalties = (Object.keys(HEALTH_WEIGHTS) as Array<keyof typeof HEALTH_WEIGHTS>)
    .map((issue) => {
      const count = Math.max(0, Math.min(images, summary[issue] ?? 0));
      return { issue, count, points: (HEALTH_WEIGHTS[issue] * count) / images };
    })
    .filter((p) => p.count > 0)
    .sort((a, b) => b.points - a.points);
  const imageScore = Math.max(0, 100 - penalties.reduce((t, p) => t + p.points, 0));
  const raw = psi == null ? imageScore : imageScore * (1 - PSI_WEIGHT) + psi * PSI_WEIGHT;
  const score = Math.max(0, Math.min(100, Math.round(raw)));
  return {
    score,
    imageScore: Math.round(imageScore),
    psiScore: psi,
    tone: healthTone(score),
    label: healthLabel(score),
    penalties: penalties.map((p) => ({ ...p, points: Math.round(p.points * 10) / 10 })),
  };
}

export interface OnboardingState {
  scanned: boolean;
  seen: boolean;
  fixed: boolean;
}

export function onboardingProgress(s: OnboardingState) {
  const steps = [
    { key: "scan", label: "Scan your store", done: s.scanned, href: "/app/speed", cta: "Scan my store" },
    { key: "see", label: "See the problems", done: s.seen, href: "/app/speed", cta: "Open Speed report" },
    { key: "fix", label: "Fix them", done: s.fixed, href: "/app/speed", cta: "Fix problems" },
  ];
  // A step only counts once the ones before it are done.
  let ok = true;
  for (const st of steps) {
    st.done = ok && st.done;
    ok = st.done;
  }
  const done = steps.filter((x) => x.done).length;
  return { steps, done, total: steps.length, complete: done === steps.length };
}

/** Hours after which the dashboard starts a fresh background scan. */
export const AUTO_RESCAN_HOURS = 24;

/** Record a snapshot when the score changed, or when the last one is older than `minGapMs` (keeps history light). */
export function shouldSnapshot(last: { score: number; createdAt: Date } | null, score: number, now = new Date(), minGapMs = 6 * 3600_000): boolean {
  if (!last) return true;
  if (last.score !== score) return true;
  return now.getTime() - last.createdAt.getTime() >= minGapMs;
}

export function isStale(finishedAt: Date | string | null | undefined, now = new Date(), hours = AUTO_RESCAN_HOURS): boolean {
  if (!finishedAt) return true;
  return now.getTime() - new Date(finishedAt).getTime() >= hours * 3600_000;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(date: Date | string | null | undefined, now = new Date()): string {
  if (!date) return "never";
  const s = Math.max(0, Math.round((now.getTime() - new Date(date).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** SVG polyline points for a sparkline (0-100 scores, oldest first). */
export function sparklinePoints(scores: number[], width = 160, height = 40, pad = 3): string {
  if (scores.length === 0) return "";
  const step = scores.length > 1 ? (width - pad * 2) / (scores.length - 1) : 0;
  return scores
    .map((v, i) => {
      const x = scores.length > 1 ? pad + i * step : width / 2;
      const y = pad + (1 - Math.max(0, Math.min(100, v)) / 100) * (height - pad * 2);
      return `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;
    })
    .join(" ");
}
