import { describe, expect, it } from "vitest";
import { classifyScannedImage } from "./classify";

const base = { mimeType: "image/jpeg", fileSize: 500_000, width: 1000, height: 1000 };

describe("classifyScannedImage", () => {
  it("marks large JPG/PNG as pending", () => {
    expect(classifyScannedImage(base, 10_240)).toEqual({ status: "pending", skipReason: null });
    expect(classifyScannedImage({ ...base, mimeType: "image/png" }, 10_240).status).toBe("pending");
  });
  it("skips webp, gif and unknown formats", () => {
    expect(classifyScannedImage({ ...base, mimeType: "image/webp" }, 0)).toMatchObject({ skipReason: "already-webp" });
    expect(classifyScannedImage({ ...base, mimeType: "image/gif" }, 0)).toMatchObject({ skipReason: "animated" });
    expect(classifyScannedImage({ ...base, mimeType: "image/avif" }, 0)).toMatchObject({ skipReason: "unsupported-format" });
  });
  it("skips tiny files but not unknown sizes", () => {
    expect(classifyScannedImage({ ...base, fileSize: 2000 }, 10_240)).toMatchObject({ skipReason: "too-small" });
    expect(classifyScannedImage({ ...base, fileSize: null }, 10_240).status).toBe("pending");
  });
});
