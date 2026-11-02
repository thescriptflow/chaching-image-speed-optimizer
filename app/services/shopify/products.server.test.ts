import { describe, expect, it, vi } from "vitest";
import type { AdminClient } from "./graphql";
import { gql } from "./graphql";
import {
  getBulkOperation,
  iterateProductImages,
  listProductImages,
  parseBulkImagesJsonl,
  startBulkImageScan,
  toProductImages,
} from "./products.server";

function fakeAdmin(responses: unknown[]) {
  const calls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
  const admin: AdminClient = {
    graphql: async (query, options) => {
      calls.push({ query, variables: options?.variables });
      const next = responses.shift();
      return { json: async () => next };
    },
  };
  return { admin, calls };
}

const media = (n: number) => ({
  id: `gid://shopify/MediaImage/${n}`,
  alt: n === 1 ? "alt one" : null,
  mimeType: "image/jpeg",
  status: "READY",
  image: { url: `https://cdn.shopify.com/${n}.jpg`, width: 800, height: 600 },
  originalSource: { fileSize: 123456, url: `https://cdn.shopify.com/${n}.jpg` },
});

const product = (n: number, nodes: unknown[]) => ({
  id: `gid://shopify/Product/${n}`,
  title: `Product ${n}`,
  vendor: "Acme",
  productType: "Mug",
  media: { nodes },
});

describe("toProductImages", () => {
  it("keeps only ready MediaImage nodes and records media position", () => {
    const images = toProductImages(
      product(1, [{}, media(1), { id: "gid://shopify/Video/9" }, { ...media(2), image: null, originalSource: null }, media(3)]) as never,
    );
    expect(images.map((i) => [i.mediaId, i.position])).toEqual([
      ["gid://shopify/MediaImage/1", 1],
      ["gid://shopify/MediaImage/3", 4],
    ]);
    expect(images[0]).toMatchObject({ alt: "alt one", fileSize: 123456, vendor: "Acme", width: 800 });
  });
});

describe("listProductImages", () => {
  it("passes pagination variables and flattens images", async () => {
    const { admin, calls } = fakeAdmin([
      {
        data: {
          products: {
            pageInfo: { hasNextPage: true, endCursor: "CUR1" },
            nodes: [product(1, [media(1), media(2)]), product(2, [media(3)])],
          },
        },
      },
    ]);
    const page = await listProductImages(admin, { first: 2, after: "PREV", query: "title:mug" });
    expect(page).toMatchObject({ hasNextPage: true, endCursor: "CUR1", productCount: 2 });
    expect(page.images).toHaveLength(3);
    expect(calls[0].variables).toEqual({ first: 2, after: "PREV", query: "title:mug" });
  });

  it("clamps page size", async () => {
    const { admin, calls } = fakeAdmin([
      { data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } },
    ]);
    await listProductImages(admin, { first: 500 });
    expect(calls[0].variables?.first).toBe(50);
  });
});

describe("iterateProductImages", () => {
  it("follows cursors until the last page", async () => {
    const page = (cursor: string | null, next: boolean, n: number) => ({
      data: { products: { pageInfo: { hasNextPage: next, endCursor: cursor }, nodes: [product(n, [media(n)])] } },
    });
    const { admin, calls } = fakeAdmin([page("A", true, 1), page("B", true, 2), page(null, false, 3)]);
    const all: string[] = [];
    for await (const batch of iterateProductImages(admin)) all.push(...batch.map((i) => i.mediaId));
    expect(all).toHaveLength(3);
    expect(calls.map((c) => c.variables?.after)).toEqual([null, "A", "B"]);
  });
});

describe("bulk operation helper", () => {
  it("starts a bulk scan and surfaces userErrors", async () => {
    const ok = fakeAdmin([
      { data: { bulkOperationRunQuery: { bulkOperation: { id: "gid://shopify/BulkOperation/1", status: "CREATED" }, userErrors: [] } } },
    ]);
    expect(await startBulkImageScan(ok.admin)).toMatchObject({ id: "gid://shopify/BulkOperation/1" });
    expect(ok.calls[0].variables?.query).toContain("products");

    const bad = fakeAdmin([
      { data: { bulkOperationRunQuery: { bulkOperation: null, userErrors: [{ message: "A bulk operation is already in progress" }] } } },
    ]);
    await expect(startBulkImageScan(bad.admin)).rejects.toThrow(/already in progress/);
  });

  it("reads bulk operation status", async () => {
    const { admin } = fakeAdmin([
      { data: { bulkOperation: { id: "x", status: "COMPLETED", url: "https://example/out.jsonl" } } },
    ]);
    expect(await getBulkOperation(admin, "x")).toMatchObject({ status: "COMPLETED" });
  });

  it("parses JSONL with children after parents", () => {
    const lines = [
      { id: "gid://shopify/Product/1", title: "A", vendor: "V", productType: "T" },
      { ...media(1), __parentId: "gid://shopify/Product/1" },
      { __parentId: "gid://shopify/Product/1" }, // a video: fragment did not match
      { ...media(2), __parentId: "gid://shopify/Product/1" },
      { id: "gid://shopify/Product/2", title: "B", vendor: "", productType: "" },
      { ...media(3), __parentId: "gid://shopify/Product/2" },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n");
    const images = parseBulkImagesJsonl(lines + "\n");
    expect(images.map((i) => [i.productTitle, i.mediaId, i.position])).toEqual([
      ["A", "gid://shopify/MediaImage/1", 0],
      ["A", "gid://shopify/MediaImage/2", 2],
      ["B", "gid://shopify/MediaImage/3", 0],
    ]);
  });
});

describe("gql", () => {
  it("retries when throttled then succeeds", async () => {
    const sleep = vi.fn(async () => undefined);
    const { admin, calls } = fakeAdmin([
      { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] },
      { data: { ok: true } },
    ]);
    expect(await gql(admin, "query { ok }", undefined, { sleep })).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledOnce();
  });

  it("throws on non-throttle errors", async () => {
    const { admin } = fakeAdmin([{ errors: [{ message: "Access denied for products field" }] }]);
    await expect(gql(admin, "query { x }")).rejects.toThrow(/Access denied/);
  });
});
