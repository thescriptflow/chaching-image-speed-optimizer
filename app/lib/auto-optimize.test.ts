import { describe, expect, it } from "vitest";
import { decideAutoOptimize } from "./auto-optimize";

const rows = [
  { id: "new", status: "pending" },
  { id: "done", status: "optimized" },
  { id: "ours", status: "skipped" }, // e.g. WebP produced by the app
  { id: "back", status: "restored" },
];

describe("decideAutoOptimize", () => {
  it("toggle off is a no-op", () => {
    expect(decideAutoOptimize({ enabled: false, activeJob: false, credits: 10, rows })).toEqual({ action: "noop", reason: "disabled" });
  });
  it("only picks new pending images (loop prevention)", () => {
    expect(decideAutoOptimize({ enabled: true, activeJob: false, credits: 10, rows })).toEqual({ action: "run", imageIds: ["new"] });
  });
  it("update webhook after our own swap does nothing", () => {
    const after = rows.filter((r) => r.id !== "new");
    expect(decideAutoOptimize({ enabled: true, activeJob: false, credits: 10, rows: after })).toEqual({ action: "noop", reason: "nothing-new" });
  });
  it("does nothing while another job runs", () => {
    expect(decideAutoOptimize({ enabled: true, activeJob: true, credits: 10, rows })).toEqual({ action: "noop", reason: "busy" });
  });
  it("reports credit exhaustion", () => {
    expect(decideAutoOptimize({ enabled: true, activeJob: false, credits: 0, rows })).toEqual({ action: "no-credits", imageIds: ["new"] });
  });
});
