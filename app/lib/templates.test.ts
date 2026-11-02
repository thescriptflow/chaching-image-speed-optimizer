import { describe, expect, it } from "vitest";
import {
  dedupeFilename,
  filenameFromUrl,
  findUnknownVariables,
  previewTemplates,
  renderAltText,
  renderFilename,
  slugify,
  withExtension,
} from "./templates";

const ctx = {
  product_title: "Café Crème Mug",
  vendor: "Acme & Co",
  product_type: "Kitchen",
  index: 2,
};

describe("slugify", () => {
  it("folds accents, lowercases and hyphenates", () => {
    expect(slugify("Café Crème Mug!")).toBe("cafe-creme-mug");
  });
  it("turns ampersands into 'and'", () => {
    expect(slugify("Salt & Pepper")).toBe("salt-and-pepper");
  });
  it("trims hyphens and respects max length", () => {
    expect(slugify("--Hello World--")).toBe("hello-world");
    expect(slugify("abcdefghij", 5)).toBe("abcde");
    expect(slugify("ab cdefghij", 3)).toBe("ab");
  });
  it("returns empty string for non-latin only input", () => {
    expect(slugify("日本語")).toBe("");
  });
});

describe("renderAltText", () => {
  it("fills all supported variables", () => {
    expect(
      renderAltText("{product_title} by {vendor} ({product_type}) #{index}", ctx),
    ).toBe("Café Crème Mug by Acme & Co (Kitchen) #2");
  });
  it("is case-insensitive for variable names", () => {
    expect(renderAltText("{Product_Title}", ctx)).toBe("Café Crème Mug");
  });
  it("cleans dangling separators when a value is empty", () => {
    expect(
      renderAltText("{product_title} - {vendor} - {product_type}", {
        product_title: "Mug",
        vendor: "",
        product_type: "Kitchen",
      }),
    ).toBe("Mug - Kitchen");
    expect(renderAltText("{vendor} - {product_title}", { product_title: "Mug" })).toBe("Mug");
  });
  it("keeps unknown variables so typos are visible", () => {
    expect(renderAltText("{product_title} {colour}", ctx)).toBe("Café Crème Mug {colour}");
  });
  it("limits to 512 characters", () => {
    const out = renderAltText("{product_title}", { product_title: "x".repeat(600) });
    expect(out).toHaveLength(512);
  });
});

describe("findUnknownVariables", () => {
  it("reports unsupported variables once", () => {
    expect(findUnknownVariables("{product_title} {foo} {foo} {bar}")).toEqual(["foo", "bar"]);
    expect(findUnknownVariables("{product_title}-{index}")).toEqual([]);
  });
});

describe("renderFilename", () => {
  it("builds a slugged filename with extension", () => {
    expect(
      renderFilename("{product_title}-{vendor}-{index}", ctx, { extension: "webp" }),
    ).toBe("cafe-creme-mug-acme-and-co-2.webp");
  });
  it("accepts an extension with a leading dot and any case", () => {
    expect(renderFilename("{index}", ctx, { extension: ".WEBP" })).toBe("2.webp");
  });
  it("falls back when the template renders empty", () => {
    expect(renderFilename("{vendor}", {}, { extension: "webp", fallback: "My Product" })).toBe("my-product.webp");
    expect(renderFilename("{vendor}", {}, { extension: "webp" })).toBe("image.webp");
  });
});

describe("filename helpers", () => {
  it("withExtension swaps the extension", () => {
    expect(withExtension("photo.final.JPG", "webp")).toBe("photo.final.webp");
    expect(withExtension("noext", ".webp")).toBe("noext.webp");
  });
  it("filenameFromUrl strips query and decodes", () => {
    expect(filenameFromUrl("https://cdn.shopify.com/s/files/1/a%20b.jpg?v=123")).toBe("a b.jpg");
    expect(filenameFromUrl("not a url/x.png?v=1")).toBe("x.png");
  });
  it("dedupeFilename appends counters before the extension", () => {
    const seen = new Map<string, number>();
    expect(dedupeFilename("a.webp", seen)).toBe("a.webp");
    expect(dedupeFilename("a.webp", seen)).toBe("a-2.webp");
    expect(dedupeFilename("a.webp", seen)).toBe("a-3.webp");
  });
});

describe("previewTemplates", () => {
  it("returns before/after rows with unique filenames", () => {
    const rows = previewTemplates(
      [
        { product_title: "Mug", vendor: "Acme", index: 1, currentAlt: "", currentFilename: "IMG_1.jpg" },
        { product_title: "Mug", vendor: "Acme", index: 1, currentAlt: "old", currentFilename: "IMG_2.png" },
      ],
      { altTemplate: "{product_title} by {vendor}", filenameTemplate: "{product_title}-{index}" },
    );
    expect(rows).toEqual([
      { currentAlt: "", newAlt: "Mug by Acme", currentFilename: "IMG_1.jpg", newFilename: "mug-1.webp" },
      { currentAlt: "old", newAlt: "Mug by Acme", currentFilename: "IMG_2.png", newFilename: "mug-1-2.webp" },
    ]);
  });
});
