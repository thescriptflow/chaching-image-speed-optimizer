import { createHash } from "node:crypto";

export function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Characters that are safe in a path segment / object key. */
function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function shopPrefix(shop: string): string {
  return `${safeSegment(shop)}/`;
}

/**
 * Key layout: `<shop>/<imageId>/<sha256>.<ext>`. Content-addressed per image so
 * re-running a backup of identical bytes is idempotent.
 */
export function buildBackupKey(args: {
  shop: string;
  imageId: string;
  sha256: string;
  extension: string;
}): string {
  const ext = safeSegment(args.extension.replace(/^\./, "").toLowerCase()) || "bin";
  return `${shopPrefix(args.shop)}${safeSegment(args.imageId)}/${args.sha256}.${ext}`;
}

export function extensionForMime(mimeType: string | null | undefined): string {
  switch (mimeType) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return "bin";
  }
}
