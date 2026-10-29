/** Image audit rules (pure; shared by server and UI). */

export const OVERSIZED_BYTES = 300 * 1024;
export const OVERSIZED_WIDTH = 2500;
export const MESSY_FILENAME_MAX = 60;

export const ISSUE = {
  OVERSIZED: "oversized",
  NOT_WEBP: "not-webp",
  MISSING_ALT: "missing-alt",
  MESSY_FILENAME: "messy-filename",
} as const;
export type Issue = (typeof ISSUE)[keyof typeof ISSUE];

export const ISSUE_LABEL: Record<Issue, string> = {
  oversized: "Oversized",
  "not-webp": "Not WebP",
  "missing-alt": "Missing alt text",
  "messy-filename": "Messy filename",
};

export interface AuditImageInput {
  productId: string;
  productTitle: string;
  mediaId: string;
  url: string;
  alt: string | null;
  width: number | null;
  fileSize: number | null;
  mimeType: string | null;
}

export interface AuditRow {
  productId: string;
  productTitle: string;
  mediaId: string;
  url: string;
  filename: string;
  bytes: number | null;
  width: number | null;
  issues: Issue[];
}

export function filenameOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    return decodeURIComponent(url.split("?")[0].split("/").pop() ?? "");
  }
}

/** Filenames that carry no SEO meaning: camera defaults, hashes, UUIDs, numbers, very long names. */
export function isMessyFilename(filename: string): boolean {
  const base = filename.replace(/\.[a-z0-9]+$/i, "").replace(/_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "");
  if (!base) return true;
  if (base.length > MESSY_FILENAME_MAX) return true;
  if (/^(img|dsc|dscn|dcim|pxl|photo|image|screenshot|screen[ _-]?shot|whatsapp[ _-]?image|untitled)[\s_-]*\d*/i.test(base) && /\d/.test(base)) return true;
  if (/^[\d_\s-]+$/.test(base)) return true;
  if (/^[0-9a-f]{12,}$/i.test(base.replace(/[-_]/g, ""))) return true;
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(base)) return true;
  return false;
}

export function isWebpImage(img: Pick<AuditImageInput, "mimeType" | "url">): boolean {
  const mime = (img.mimeType ?? "").toLowerCase();
  if (mime) return mime === "image/webp";
  return /\.webp$/i.test(filenameOf(img.url));
}

export function auditImage(img: AuditImageInput): AuditRow {
  const issues: Issue[] = [];
  const filename = filenameOf(img.url);
  if ((img.fileSize ?? 0) > OVERSIZED_BYTES || (img.width ?? 0) > OVERSIZED_WIDTH) issues.push(ISSUE.OVERSIZED);
  if (!isWebpImage(img)) issues.push(ISSUE.NOT_WEBP);
  if (!img.alt || !img.alt.trim()) issues.push(ISSUE.MISSING_ALT);
  if (isMessyFilename(filename)) issues.push(ISSUE.MESSY_FILENAME);
  return {
    productId: img.productId,
    productTitle: img.productTitle,
    mediaId: img.mediaId,
    url: img.url,
    filename,
    bytes: img.fileSize,
    width: img.width,
    issues,
  };
}

export interface AuditSummary {
  images: number;
  flagged: number;
  oversized: number;
  "not-webp": number;
  "missing-alt": number;
  "messy-filename": number;
}

export function summarize(rows: AuditRow[], totalImages: number): AuditSummary {
  const s: AuditSummary = { images: totalImages, flagged: 0, oversized: 0, "not-webp": 0, "missing-alt": 0, "messy-filename": 0 };
  for (const r of rows) {
    if (r.issues.length) s.flagged++;
    for (const i of r.issues) s[i]++;
  }
  return s;
}

/** Typical 4G throughput used for the load-time estimate (9 Mbps). */
export const ASSUMED_4G_BYTES_PER_SEC = (9 * 1_000_000) / 8;

/** Seconds needed to download `bytes` on the assumed 4G connection. */
export function estimateSecondsSaved(bytes: number, bytesPerSec = ASSUMED_4G_BYTES_PER_SEC): number {
  if (!bytes || bytes <= 0) return 0;
  return Math.round((bytes / bytesPerSec) * 10) / 10;
}

/** Max flagged rows stored per audit (keeps the row JSON small). */
export const AUDIT_ROW_CAP = 2000;

export async function collectAudit(
  pages: AsyncIterable<AuditImageInput[]>,
): Promise<{ rows: AuditRow[]; summary: AuditSummary; productCount: number; imageCount: number; totalBytes: number }> {
  const flagged: AuditRow[] = [];
  const products = new Set<string>();
  let imageCount = 0;
  let totalBytes = 0;
  const all: AuditRow[] = [];
  for await (const page of pages) {
    for (const img of page) {
      products.add(img.productId);
      imageCount++;
      totalBytes += img.fileSize ?? 0;
      const row = auditImage(img);
      all.push(row);
      if (row.issues.length && flagged.length < AUDIT_ROW_CAP) flagged.push(row);
    }
  }
  return { rows: flagged, summary: summarize(all, imageCount), productCount: products.size, imageCount, totalBytes };
}

