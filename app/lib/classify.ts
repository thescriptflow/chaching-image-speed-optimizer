import { IMAGE_STATUS } from "./constants";

export interface ScannedImageInfo {
  mimeType: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
}

/**
 * Cheap pre-classification at scan time (no download): decide whether an
 * image is worth optimizing. The processing step re-checks with real bytes.
 */
export function classifyScannedImage(
  info: ScannedImageInfo,
  minBytes: number,
): { status: string; skipReason: string | null } {
  const mime = (info.mimeType ?? "").toLowerCase();
  if (mime === "image/webp") return { status: IMAGE_STATUS.SKIPPED, skipReason: "already-webp" };
  if (mime && mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/jpg") {
    return {
      status: IMAGE_STATUS.SKIPPED,
      skipReason: mime === "image/gif" ? "animated" : "unsupported-format",
    };
  }
  if (info.fileSize != null && info.fileSize < minBytes) {
    return { status: IMAGE_STATUS.SKIPPED, skipReason: "too-small" };
  }
  return { status: IMAGE_STATUS.PENDING, skipReason: null };
}
