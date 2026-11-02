import { describe, expect, it } from "vitest";
import { parseSettingsForm } from "./settings";

function form(values: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}
const valid = { quality: "75", altTemplate: "{product_title}", filenameTemplate: "{product_title}-{index}" };

describe("parseSettingsForm", () => {
  it("accepts a valid form and applies defaults", () => {
    const res = parseSettingsForm(form({ ...valid, applyAltText: "on" }));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toMatchObject({ quality: 75, applyAltText: true, applyFilename: false, lossless: false, minBytes: 10240, maxDimension: 0 });
    }
  });
  it("rejects out-of-range quality", () => {
    for (const q of ["0", "101", "abc"]) {
      const res = parseSettingsForm(form({ ...valid, quality: q }));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.errors.quality).toBeTruthy();
    }
  });
  it("rejects unknown template variables and empty templates", () => {
    const res = parseSettingsForm(form({ quality: "80", altTemplate: "{colour}", filenameTemplate: "" }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.altTemplate).toMatch(/colour/);
      expect(res.errors.filenameTemplate).toBeTruthy();
    }
  });
  it("validates max dimension", () => {
    expect(parseSettingsForm(form({ ...valid, maxDimension: "50" })).ok).toBe(false);
    expect(parseSettingsForm(form({ ...valid, maxDimension: "2048" })).ok).toBe(true);
  });
});
