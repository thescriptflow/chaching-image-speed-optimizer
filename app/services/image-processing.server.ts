import sharp, { type Metadata, type OutputInfo } from "sharp";
import { QUALITY_MAX, QUALITY_MIN } from "../lib/constants";

export type SkipReason =
  | "unsupported-format"
  | "already-webp"
  | "animated"
  | "too-small"
  | "no-savings"
  | "invalid-image";

export interface OptimizeOptions {
  /** WebP quality 1-100 (ignored when lossless). */
  quality: number;
  lossless?: boolean;
  /** Skip inputs smaller than this many bytes. */
  minBytes?: number;
  /** Skip inputs whose longest side is below this many pixels. */
  minDimension?: number;
  /** Resize so the longest side is at most this; 0/undefined disables. */
  maxDimension?: number;
  /**
   * Skip when the output is not at least this fraction smaller than the input
   * (0.02 = must save 2%). Protects against "optimising" into bigger files.
   */
  minSavingsRatio?: number;
}

export type OptimizeResult =
  | {
      status: "optimized";
      buffer: Buffer;
      mimeType: "image/webp";
      extension: "webp";
      originalBytes: number;
      optimizedBytes: number;
      width: number;
      height: number;
      sourceFormat: "jpeg" | "png";
    }
  | {
      status: "skipped";
      reason: SkipReason;
      originalBytes: number;
      width?: number;
      height?: number;
    };

export function clampQuality(q: number): number {
  if (!Number.isFinite(q)) return 80;
  return Math.min(QUALITY_MAX, Math.max(QUALITY_MIN, Math.round(q)));
}

const DEFAULTS = {
  minBytes: 10 * 1024,
  minDimension: 16,
  minSavingsRatio: 0.02,
};

/**
 * Compress and convert a JPG/PNG to WebP. Never throws for bad input: returns a
 * `skipped` result with a reason instead, so batch jobs keep going.
 */
export async function optimizeToWebp(
  input: Buffer,
  options: OptimizeOptions,
): Promise<OptimizeResult> {
  const originalBytes = input.length;
  const minBytes = options.minBytes ?? DEFAULTS.minBytes;
  const minDimension = options.minDimension ?? DEFAULTS.minDimension;
  const minSavings = options.minSavingsRatio ?? DEFAULTS.minSavingsRatio;

  let meta: Metadata;
  try {
    meta = await sharp(input, { failOn: "error" }).metadata();
  } catch {
    return { status: "skipped", reason: "invalid-image", originalBytes };
  }

  const { width, height, format } = meta;

  if (format === "webp") {
    return { status: "skipped", reason: "already-webp", originalBytes, width, height };
  }
  if (format !== "jpeg" && format !== "png") {
    return { status: "skipped", reason: "unsupported-format", originalBytes, width, height };
  }
  // sharp reports `pages` > 1 for animated inputs (APNG).
  if ((meta.pages ?? 1) > 1) {
    return { status: "skipped", reason: "animated", originalBytes, width, height };
  }
  if (
    originalBytes < minBytes ||
    !width ||
    !height ||
    Math.max(width, height) < minDimension
  ) {
    return { status: "skipped", reason: "too-small", originalBytes, width, height };
  }

  let pipeline = sharp(input, { failOn: "error" }).rotate(); // honour EXIF orientation
  const maxDim = options.maxDimension ?? 0;
  if (maxDim > 0 && Math.max(width, height) > maxDim) {
    pipeline = pipeline.resize({
      width: maxDim,
      height: maxDim,
      fit: "inside",
      withoutEnlargement: true,
    });
  }

  let data: Buffer;
  let info: OutputInfo;
  try {
    const out = await pipeline
      .webp(
        options.lossless
          ? { lossless: true, effort: 4 }
          : { quality: clampQuality(options.quality), effort: 4 },
      )
      .toBuffer({ resolveWithObject: true });
    data = out.data;
    info = out.info;
  } catch {
    return { status: "skipped", reason: "invalid-image", originalBytes, width, height };
  }

  if (data.length > originalBytes * (1 - minSavings)) {
    return { status: "skipped", reason: "no-savings", originalBytes, width, height };
  }

  return {
    status: "optimized",
    buffer: data,
    mimeType: "image/webp",
    extension: "webp",
    originalBytes,
    optimizedBytes: data.length,
    width: info.width,
    height: info.height,
    sourceFormat: format,
  };
}

/** Human readable explanation for a skip reason. */
export function describeSkipReason(reason: string): string {
  switch (reason) {
    case "already-webp":
      return "Already WebP";
    case "animated":
      return "Animated image";
    case "too-small":
      return "Already tiny";
    case "no-savings":
      return "No size savings";
    case "unsupported-format":
      return "Unsupported format";
    case "invalid-image":
      return "Could not read image";
    default:
      return reason;
  }
}
