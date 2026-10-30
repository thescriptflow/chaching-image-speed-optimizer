import { describe, expect, it } from "vitest";
import { computeHealthScore, onboardingProgress } from "./health";

const s = (o: Partial<Record<string, number>>) => ({ images: 100, flagged: 0, oversized: 0, "not-webp": 0, "missing-alt": 0, "messy-filename": 0, "weak-alt": 0, ...o });

describe("computeHealthScore", () => {
  it("is null with no audit and no speed score", () => {
    expect(computeHealthScore(null)).toBeNull();
    expect(computeHealthScore(s({ images: 0 }))).toBeNull();
  });
  it("is 100 for a clean store", () => {
    expect(computeHealthScore(s({}))!.score).toBe(100);
  });
  it("is 0 when every image has every issue", () => {
    expect(computeHealthScore(s({ oversized: 100, "not-webp": 100, "missing-alt": 100, "messy-filename": 100, "weak-alt": 100 }))!.score).toBe(0);
  });
  it("weights issues by share of images", () => {
    const h = computeHealthScore(s({ oversized: 50, "missing-alt": 10 }))!;
    expect(h.score).toBe(83); // 100 - 15 - 2
    expect(h.penalties[0]).toEqual({ issue: "oversized", count: 50, points: 15 });
    expect(h.tone).toBe("success");
  });
  it("blends in the PageSpeed score (30%)", () => {
    expect(computeHealthScore(s({}), 40)!.score).toBe(82);
    expect(computeHealthScore(s({ "not-webp": 100 }), 20)!.score).toBe(59); // 75*0.7 + 6
  });
  it("uses PageSpeed alone when there is no audit, clamps bad input", () => {
    expect(computeHealthScore(null, 45)).toMatchObject({ score: 45, tone: "critical" });
    expect(computeHealthScore(s({ oversized: 500 }))!.score).toBe(70);
    expect(computeHealthScore(s({}), 250)!.score).toBe(100);
  });
});

describe("onboardingProgress", () => {
  it("counts steps in order", () => {
    expect(onboardingProgress({ scanned: true, seen: false, fixed: true }).done).toBe(1);
    expect(onboardingProgress({ scanned: true, seen: true, fixed: true }).complete).toBe(true);
  });
});
