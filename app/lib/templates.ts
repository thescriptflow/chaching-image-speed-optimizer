import { ALT_MAX_LENGTH, FILENAME_MAX_LENGTH } from "./constants";

/**
 * Alt text and filename templates.
 *
 * Supported variables: {product_title}, {vendor}, {product_type}, {index}.
 * Unknown variables are left untouched so merchants can see typos in the
 * preview; use `findUnknownVariables` to warn about them.
 */

export const TEMPLATE_VARIABLES = [
  "product_title",
  "vendor",
  "product_type",
  "index",
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

export interface TemplateContext {
  product_title?: string | null;
  vendor?: string | null;
  product_type?: string | null;
  /** 1-based position of the image within its product. */
  index?: number | null;
}

const VARIABLE_PATTERN = /\{([a-z_]+)\}/gi;

function valueFor(name: string, ctx: TemplateContext): string | undefined {
  const key = name.toLowerCase() as TemplateVariable;
  if (!(TEMPLATE_VARIABLES as readonly string[]).includes(key)) return undefined;
  const value = ctx[key];
  if (value === null || value === undefined) return "";
  return String(value);
}

/** Variables used in the template that we do not support. */
export function findUnknownVariables(template: string): string[] {
  const unknown = new Set<string>();
  for (const match of template.matchAll(VARIABLE_PATTERN)) {
    const name = match[1];
    if (!(TEMPLATE_VARIABLES as readonly string[]).includes(name.toLowerCase())) {
      unknown.add(name);
    }
  }
  return [...unknown];
}

function substitute(template: string, ctx: TemplateContext): string {
  return template.replace(VARIABLE_PATTERN, (whole, name: string) => {
    const v = valueFor(name, ctx);
    return v === undefined ? whole : v;
  });
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Remove separators left dangling when a variable was empty ("A -  - B"). */
function tidyAlt(s: string): string {
  return collapseWhitespace(
    s
      .replace(/(\s*[-–—|,:]\s*){2,}/g, " - ")
      .replace(/^[\s\-–—|,:]+/, "")
      .replace(/[\s\-–—|,:]+$/, ""),
  );
}

/** Render an alt text. Result is trimmed and limited to Shopify's 512 chars. */
export function renderAltText(template: string, ctx: TemplateContext): string {
  const out = tidyAlt(substitute(template, ctx));
  return out.length > ALT_MAX_LENGTH
    ? out.slice(0, ALT_MAX_LENGTH).trimEnd()
    : out;
}

/** SEO friendly slug: ascii, lowercase, hyphen separated. */
export function slugify(input: string, maxLength = FILENAME_MAX_LENGTH): string {
  const slug = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, maxLength).replace(/-+$/g, "");
}

export interface FilenameOptions {
  /** Extension without the dot, e.g. "webp". */
  extension: string;
  /** Used when the template renders to an empty slug. */
  fallback?: string;
}

/** Render a filename (slug + extension) from a template. */
export function renderFilename(
  template: string,
  ctx: TemplateContext,
  options: FilenameOptions,
): string {
  const ext = options.extension.replace(/^\./, "").toLowerCase();
  const slug =
    slugify(substitute(template, ctx)) ||
    slugify(options.fallback ?? "") ||
    "image";
  return `${slug}.${ext}`;
}

/** Replace the extension of an existing filename. */
export function withExtension(filename: string, extension: string): string {
  const ext = extension.replace(/^\./, "");
  const dot = filename.lastIndexOf(".");
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  return `${base}.${ext}`;
}

/**
 * Make `filename` unique among names already recorded in `seen` by appending
 * -2, -3, ... before the extension. Records the final name in `seen`.
 */
export function dedupeFilename(
  filename: string,
  seen: Map<string, number>,
): string {
  const count = (seen.get(filename) ?? 0) + 1;
  seen.set(filename, count);
  if (count === 1) return filename;
  const dot = filename.lastIndexOf(".");
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : "";
  return dedupeFilename(`${base}-${count}${ext}`, seen);
}

/** Filename portion of a URL path (query string removed). */
export function filenameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  } catch {
    return url.split("?")[0].split("/").pop() ?? "";
  }
}

export interface PreviewItem extends TemplateContext {
  /** Current alt text, for the before/after table. */
  currentAlt?: string | null;
  /** Current filename (with extension). */
  currentFilename?: string | null;
}

export interface TemplatePreviewRow {
  currentAlt: string;
  newAlt: string;
  currentFilename: string;
  newFilename: string;
}

/**
 * Preview what templates would produce. Filenames are guaranteed unique
 * within the preview by appending -2, -3, ... to duplicates.
 */
export function previewTemplates(
  items: PreviewItem[],
  templates: { altTemplate: string; filenameTemplate: string },
  extension = "webp",
): TemplatePreviewRow[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    let newFilename = renderFilename(templates.filenameTemplate, item, {
      extension,
      fallback: item.product_title ?? "",
    });
    newFilename = dedupeFilename(newFilename, seen);
    return {
      currentAlt: item.currentAlt ?? "",
      newAlt: renderAltText(templates.altTemplate, item),
      currentFilename: item.currentFilename ?? "",
      newFilename,
    };
  });
}
