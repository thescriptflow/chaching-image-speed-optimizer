/** One-time credit packs (USD). Purchased credits never expire. */
export const PLANS = [
  { id: "basic", name: "Basic", price: 15, credits: 1_000 },
  { id: "medium", name: "Medium", price: 39, credits: 10_000 },
  { id: "expert", name: "Expert", price: 149, credits: 100_000 },
] as const;
export type PlanId = (typeof PLANS)[number]["id"];

export function findPlan(id: string | null | undefined) {
  return PLANS.find((p) => p.id === id) ?? null;
}

/** UTC month key, e.g. 2026-10. */
export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Start of the next UTC month (when free credits top up again). */
export function nextResetDate(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}
