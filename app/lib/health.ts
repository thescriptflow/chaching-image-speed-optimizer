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
