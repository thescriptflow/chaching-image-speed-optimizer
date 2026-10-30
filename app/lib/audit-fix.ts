/** Plans the free (no-credit) part of a Speed-report fix: alt text and filename only. Pure. */
import { auditImage, filenameOf, ISSUE, isMessyFilename, type AuditImageInput } from "./audit";
import { renderAltText, renderFilename } from "./templates";

export interface FixImageInput extends AuditImageInput {
  vendor: string;
  productType: string;
  /** 1-based position within the product. */
  index: number;
}

export interface FixTemplates {
  altTemplate: string;
  filenameTemplate: string;
}

export interface MetadataChange {
  mediaId: string;
  productId: string;
  alt?: string;
  filename?: string;
}

export interface FixPlan {
  /** Free alt/filename updates. */
  metadata: MetadataChange[];
  /** Images that still need WebP conversion/compression (costs credits). */
  convert: FixImageInput[];
}

function extOf(filename: string): string {
  const m = filename.match(/\.([a-z0-9]+)$/i);
  return (m?.[1] ?? "jpg").toLowerCase();
}

/**
 * Alt text is only written where it is missing; filenames only where messy.
 * The file extension is kept (Shopify rejects extension changes on fileUpdate).
 * Images that need conversion get their alt/filename from the optimize job instead,
 * unless `alsoForConverted` is true.
 */
export function planFix(images: FixImageInput[], t: FixTemplates, opts: { alsoForConverted?: boolean } = {}): FixPlan {
  const plan: FixPlan = { metadata: [], convert: [] };
  const used = new Set(images.map((i) => filenameOf(i.url).toLowerCase()));
  for (const img of images) {
    const row = auditImage(img);
    const needsConvert = row.issues.includes(ISSUE.NOT_WEBP) || row.issues.includes(ISSUE.OVERSIZED);
    if (needsConvert) plan.convert.push(img);
    if (needsConvert && !opts.alsoForConverted) continue;
    const ctx = { product_title: img.productTitle, vendor: img.vendor, product_type: img.productType, index: img.index };
    const change: MetadataChange = { mediaId: img.mediaId, productId: img.productId };
    if (row.issues.includes(ISSUE.MISSING_ALT) || row.issues.includes(ISSUE.WEAK_ALT)) {
      const alt = renderAltText(t.altTemplate, ctx).trim() || img.productTitle.trim();
      if (alt) change.alt = alt;
    }
    const current = filenameOf(img.url);
    if (isMessyFilename(current)) {
      const ext = extOf(current);
      let name = renderFilename(t.filenameTemplate, ctx, { extension: ext, fallback: img.productTitle });
      if (isMessyFilename(name)) name = renderFilename("{product_title}-{index}", ctx, { extension: ext, fallback: "product-image" });
      let n = 2;
      const base = name.replace(/\.[a-z0-9]+$/i, "");
      while (used.has(name.toLowerCase()) && name.toLowerCase() !== current.toLowerCase()) name = `${base}-${n++}.${ext}`;
      if (name.toLowerCase() !== current.toLowerCase() && !isMessyFilename(name)) {
        used.add(name.toLowerCase());
        change.filename = name;
      }
    }
    if (change.alt || change.filename) plan.metadata.push(change);
  }
  return plan;
}
