import { describe, expect, it } from "vitest";
import { describeError } from "./errors";

describe("describeError", () => {
  it("never returns [object ...]", () => {
    const cases: unknown[] = [new Response(null, { status: 401 }), new Error("boom"), "x", { message: "m" }, { a: 1 }, {}, null, undefined];
    for (const c of cases) expect(describeError(c)).not.toMatch(/\[object /);
  });
  it("describes a Response by status", () => {
    expect(describeError(new Response(null, { status: 302 }))).toContain("HTTP 302");
  });
  it("keeps Error messages", () => {
    expect(describeError(new Error("Unknown plan"))).toBe("Unknown plan");
  });
});
