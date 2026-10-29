import { IMAGE_STATUS } from "./constants";

export type AutoDecision =
  | { action: "noop"; reason: "disabled" | "busy" | "nothing-new" }
  | { action: "no-credits"; imageIds: string[] }
  | { action: "run"; imageIds: string[] };

/**
 * Decide what a products/create|update webhook should do. Pure for testing.
 * Loop prevention: only brand-new (pending) images are picked. Images the app
 * already optimized, restored, skipped (incl. WebP we produced) or failed are
 * ignored, and nothing runs while another job (whose own media swaps fire
 * update webhooks) is active.
 */
export function decideAutoOptimize(args: {
  enabled: boolean;
  activeJob: boolean;
  credits: number;
  rows: Array<{ id: string; status: string }>;
}): AutoDecision {
  if (!args.enabled) return { action: "noop", reason: "disabled" };
  if (args.activeJob) return { action: "noop", reason: "busy" };
  const imageIds = args.rows.filter((r) => r.status === IMAGE_STATUS.PENDING).map((r) => r.id);
  if (imageIds.length === 0) return { action: "noop", reason: "nothing-new" };
  if (args.credits < 1) return { action: "no-credits", imageIds };
  return { action: "run", imageIds };
}
