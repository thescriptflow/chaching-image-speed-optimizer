/** Plans the free (no-credit) part of a Speed-report fix: alt text and filename only. Pure. */
import { auditImage, filenameOf, ISSUE, isMessyFilename, type AuditImageInput } from "./audit";
import { renderAltText, renderFilename, slugify } from "./templates";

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

export function extOf(filename: string): string {
  const m = filename.match(/\.([a-z0-9]+)$/i);
  return (m?.[1] ?? "jpg").toLowerCase();
}

/** Max words-ish length of the alt-derived part of a filename. */
const ALT_SLUG_MAX = 50;

/**
 * SEO filename from descriptive text (alt text or product title): slug cut at a word
 * boundary, plus "-<index>" for uniqueness, keeping the original extension
 * (Shopify's fileUpdate requires the extension to match the original).
 * Returns null if the text gives no usable slug.
 */
export function seoFilenameFromText(text: string, index: number, currentFilename: string): string | null {
  let slug = slugify(text, 200);
  if (slug.length > ALT_SLUG_MAX) {
    const cut = slug.slice(0, ALT_SLUG_MAX + 1);
    slug = cut.includes("-") ? cut.slice(0, cut.lastIndexOf("-")) : cut.slice(0, ALT_SLUG_MAX);
  }
  if (!slug) return null;
  const name = `${slug}-${index}.${extOf(currentFilename)}`;
  return isMessyFilename(name) ? null : name;
}

/** Make `name` unique within `used` (lowercase set) by appending -2, -3... before the extension. */
export function uniqueName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const base = name.slice(0, dot);
  const ext = name.slice(dot);
  let out = name;
  for (let n = 2; used.has(out.toLowerCase()); n++) out = `${base}-${n}${ext}`;
  used.add(out.toLowerCase());
  return out;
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
      // Prefer the image's own descriptive alt text (e.g. saved AI alt) over the template.
      const goodAlt = !change.alt && img.alt && !row.issues.includes(ISSUE.WEAK_ALT) ? img.alt : null;
      let name =
        (goodAlt && seoFilenameFromText(goodAlt, img.index, current)) ||
        renderFilename(t.filenameTemplate, ctx, { extension: ext, fallback: img.productTitle });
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
