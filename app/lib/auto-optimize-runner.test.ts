import { describe, expect, it } from "vitest";
import { planAutoOptimize, type AutoOptimizeDeps, type MediaSnapshot } from "./auto-optimize-runner";

function deps(over: Partial<AutoOptimizeDeps> & { snaps?: MediaSnapshot[]; busy?: boolean[] } = {}) {
  const snaps = over.snaps ?? [{ totalImages: 1, rows: [{ id: "a", status: "pending" }] }];
  const busy = over.busy ?? [false];
  let s = 0, b = 0;
  const logs: string[] = [];
  const d: AutoOptimizeDeps = {
    isEnabled: async () => true,
    hasActiveJob: async () => busy[Math.min(b++, busy.length - 1)],
    credits: async () => 10,
    snapshot: async () => snaps[Math.min(s++, snaps.length - 1)],
    sleep: async () => undefined,
    log: (m) => logs.push(m),
    ...over,
  };
  return { d, logs };
}
const fast = { mediaDelays: [1, 1, 1], busyDelays: [1, 1] };

describe("planAutoOptimize", () => {
  it("toggle off is a no-op and never touches Shopify", async () => {
    let called = false;
    const { d } = deps({ isEnabled: async () => false, snapshot: async () => { called = true; return { totalImages: 0, rows: [] }; } });
    expect(await planAutoOptimize("p1", d, fast)).toEqual({ action: "noop", reason: "disabled" });
    expect(called).toBe(false);
  });

  it("brand-new product: waits for media to become READY, then runs", async () => {
    const { d, logs } = deps({ snaps: [
      { totalImages: 1, rows: [] },
      { totalImages: 1, rows: [{ id: "a", status: "pending" }] },
    ] });
    expect(await planAutoOptimize("p2", d, fast)).toEqual({ action: "run", imageIds: ["a"] });
    expect(logs.some((l) => l.includes("still processing"))).toBe(true);
  });

  it("waits for a running job instead of dropping the event", async () => {
    const { d } = deps({ busy: [true, false, false] });
    expect(await planAutoOptimize("p3", d, fast)).toEqual({ action: "run", imageIds: ["a"] });
  });

  it("loop prevention: our own update webhook after a swap does nothing", async () => {
    const { d } = deps({ snaps: [{ totalImages: 1, rows: [{ id: "a", status: "skipped" }] }] });
    expect(await planAutoOptimize("p4", d, fast)).toEqual({ action: "noop", reason: "nothing-new" });
  });

  it("credit exhaustion is reported", async () => {
    const { d } = deps({ credits: async () => 0 });
    expect(await planAutoOptimize("p5", d, fast)).toEqual({ action: "no-credits", imageIds: ["a"] });
  });

  it("drops a duplicate webhook for the same product while one is in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { d } = deps({ isEnabled: async () => { await gate; return true; } });
    const first = planAutoOptimize("p6", d, fast);
    expect(await planAutoOptimize("p6", d, fast)).toEqual({ action: "noop", reason: "duplicate" });
    release();
    expect((await first).action).toBe("run");
  });
});
