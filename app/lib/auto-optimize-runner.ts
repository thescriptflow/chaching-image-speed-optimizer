/**
 * Orchestration for auto-optimize, written against small injected functions so
 * it can be unit tested without Shopify or a database.
 */
import { decideAutoOptimize, type AutoDecision } from "./auto-optimize";

export interface MediaSnapshot {
  /** MediaImage nodes on the product, including ones still processing. */
  totalImages: number;
  /** Images that are READY with a URL (already upserted as DB rows). */
  rows: Array<{ id: string; status: string }>;
}

export interface AutoOptimizeDeps {
  isEnabled(): Promise<boolean>;
  hasActiveJob(): Promise<boolean>;
  credits(): Promise<number>;
  /** Fetch product media from the Admin API and upsert DB rows for READY images. */
  snapshot(): Promise<MediaSnapshot>;
  sleep(ms: number): Promise<void>;
  log(msg: string): void;
}

export const MEDIA_WAIT_DELAYS_MS = [2000, 4000, 8000, 15000, 30000]; // ~60s total
export const BUSY_WAIT_DELAYS_MS = [5000, 10000, 20000, 30000, 60000, 60000, 60000]; // ~4 min

const inFlight = new Set<string>();

/** Run the full decision with waits. Returns the final decision. */
export async function planAutoOptimize(
  key: string,
  deps: AutoOptimizeDeps,
  opts: { mediaDelays?: number[]; busyDelays?: number[] } = {},
): Promise<AutoDecision | { action: "noop"; reason: "duplicate" }> {
  if (inFlight.has(key)) {
    deps.log("another webhook for this product is already being handled; skipping duplicate");
    return { action: "noop", reason: "duplicate" };
  }
  inFlight.add(key);
  try {
    if (!(await deps.isEnabled())) {
      deps.log("auto-optimize is OFF in Settings; nothing to do");
      return { action: "noop", reason: "disabled" };
    }

    // 1. Wait for any running job (incl. our own swaps) to finish instead of dropping the event.
    const busyDelays = opts.busyDelays ?? BUSY_WAIT_DELAYS_MS;
    for (let i = 0; await deps.hasActiveJob(); i++) {
      if (i >= busyDelays.length) {
        deps.log("another job is still running after waiting; giving up (save the product again later)");
        return { action: "noop", reason: "busy" };
      }
      deps.log(`another job is running; waiting ${busyDelays[i] / 1000}s`);
      await deps.sleep(busyDelays[i]);
    }

    // 2. Wait until Shopify finished processing the uploaded media.
    const mediaDelays = opts.mediaDelays ?? MEDIA_WAIT_DELAYS_MS;
    let snap = await deps.snapshot();
    for (let i = 0; snap.rows.length < snap.totalImages && i < mediaDelays.length; i++) {
      deps.log(`media still processing (${snap.rows.length}/${snap.totalImages} ready); retry in ${mediaDelays[i] / 1000}s`);
      await deps.sleep(mediaDelays[i]);
      snap = await deps.snapshot();
    }
    deps.log(`media found: ${snap.totalImages} image(s), ${snap.rows.length} ready, statuses=[${snap.rows.map((r) => r.status).join(",")}]`);

    const decision = decideAutoOptimize({
      enabled: true,
      activeJob: await deps.hasActiveJob(),
      credits: await deps.credits(),
      rows: snap.rows,
    });
    deps.log(`decision: ${decision.action}${"reason" in decision ? ` (${decision.reason})` : ` (${decision.imageIds.length} image(s))`}`);
    return decision;
  } finally {
    inFlight.delete(key);
  }
}
