import { gql, assertNoUserErrors, type AdminClient, type UserError } from "./graphql";

export interface ProductImage {
  productId: string;
  productTitle: string;
  vendor: string;
  productType: string;
  mediaId: string;
  alt: string | null;
  url: string;
  width: number | null;
  height: number | null;
  /** Bytes of the original upload, when Shopify reports it. */
  fileSize: number | null;
  mimeType: string | null;
  /** READY, PROCESSING, FAILED, UPLOADED */
  status: string;
  /** 0-based position in the product's media list. */
  position: number;
}

interface MediaNode {
  id?: string;
  alt?: string | null;
  mimeType?: string | null;
  status?: string;
  image?: { url: string; width?: number | null; height?: number | null } | null;
  originalSource?: { fileSize?: number | null; url?: string | null } | null;
}

interface ProductNode {
  id: string;
  title: string;
  vendor?: string | null;
  productType?: string | null;
  media?: { nodes: MediaNode[] };
}

const MEDIA_FIELDS = `
  ... on MediaImage {
    id
    alt
    mimeType
    status
    image { url width height }
    originalSource { fileSize url }
  }`;

export const PRODUCT_IMAGES_QUERY = `
  query ProductImages($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: TITLE) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        title
        vendor
        productType
        media(first: 50) {
          nodes { ${MEDIA_FIELDS} }
        }
      }
    }
  }`;

export function toProductImages(product: ProductNode): ProductImage[] {
  const nodes = product.media?.nodes ?? [];
  const images: ProductImage[] = [];
  nodes.forEach((m, position) => {
    // Non-image media (video, 3D) come back as empty objects.
    if (!m.id || !m.id.includes("/MediaImage/")) return;
    const url = m.image?.url ?? m.originalSource?.url;
    if (!url) return; // not READY yet
    images.push({
      productId: product.id,
      productTitle: product.title,
      vendor: product.vendor ?? "",
      productType: product.productType ?? "",
      mediaId: m.id,
      alt: m.alt ?? null,
      url,
      width: m.image?.width ?? null,
      height: m.image?.height ?? null,
      fileSize: m.originalSource?.fileSize ?? null,
      mimeType: m.mimeType ?? null,
      status: m.status ?? "READY",
      position,
    });
  });
  return images;
}

export interface ProductImagesPage {
  images: ProductImage[];
  productCount: number;
  hasNextPage: boolean;
  endCursor: string | null;
}

/** One page of products with their images (cursor pagination). */
export async function listProductImages(
  admin: AdminClient,
  args: { first?: number; after?: string | null; query?: string | null } = {},
): Promise<ProductImagesPage> {
  const first = Math.min(Math.max(args.first ?? 20, 1), 50);
  const data = await gql<{
    products: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: ProductNode[];
    };
  }>(admin, PRODUCT_IMAGES_QUERY, {
    first,
    after: args.after ?? null,
    query: args.query || null,
  });
  return {
    images: data.products.nodes.flatMap(toProductImages),
    productCount: data.products.nodes.length,
    hasNextPage: data.products.pageInfo.hasNextPage,
    endCursor: data.products.pageInfo.endCursor,
  };
}

/** Walk every page. Intended for small catalogs; use the bulk helper otherwise. */
export async function* iterateProductImages(
  admin: AdminClient,
  args: { first?: number; query?: string | null } = {},
): AsyncGenerator<ProductImage[]> {
  let after: string | null = null;
  for (;;) {
    const page: ProductImagesPage = await listProductImages(admin, { ...args, after });
    yield page.images;
    if (!page.hasNextPage) return;
    after = page.endCursor;
  }
}

// ---------------------------------------------------------------------------
// Bulk operation helper (large catalogs)
// ---------------------------------------------------------------------------

/** Query string passed to bulkOperationRunQuery. Connections only, as required. */
export const BULK_IMAGES_INNER_QUERY = `
{
  products {
    edges {
      node {
        id
        title
        vendor
        productType
        media {
          edges {
            node { ${MEDIA_FIELDS} }
          }
        }
      }
    }
  }
}`;

const BULK_RUN_MUTATION = `
  mutation StartImageScan($query: String!) {
    bulkOperationRunQuery(query: $query) {
      bulkOperation { id status }
      userErrors { field message code }
    }
  }`;

const BULK_STATUS_QUERY = `
  query ImageScanStatus($id: ID!) {
    bulkOperation(id: $id) {
      id
      status
      errorCode
      objectCount
      url
      partialDataUrl
    }
  }`;

export interface BulkOperationInfo {
  id: string;
  status: "CREATED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED" | "CANCELING" | "EXPIRED";
  errorCode?: string | null;
  objectCount?: string | null;
  url?: string | null;
  partialDataUrl?: string | null;
}

export async function startBulkImageScan(admin: AdminClient): Promise<BulkOperationInfo> {
  const data = await gql<{
    bulkOperationRunQuery: {
      bulkOperation: BulkOperationInfo | null;
      userErrors: UserError[];
    };
  }>(admin, BULK_RUN_MUTATION, { query: BULK_IMAGES_INNER_QUERY });
  assertNoUserErrors("bulkOperationRunQuery", data.bulkOperationRunQuery.userErrors);
  const op = data.bulkOperationRunQuery.bulkOperation;
  if (!op) throw new Error("Shopify did not return a bulk operation");
  return op;
}

export async function getBulkOperation(
  admin: AdminClient,
  id: string,
): Promise<BulkOperationInfo | null> {
  const data = await gql<{ bulkOperation: BulkOperationInfo | null }>(admin, BULK_STATUS_QUERY, { id });
  return data.bulkOperation;
}

/** Parse the JSONL output of BULK_IMAGES_INNER_QUERY into flat image rows. */
export function parseBulkImagesJsonl(jsonl: string): ProductImage[] {
  const products = new Map<string, ProductNode>();
  const positions = new Map<string, number>();
  const images: ProductImage[] = [];

  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as ProductNode & MediaNode & { __parentId?: string };
    if (!row.__parentId) {
      products.set(row.id as string, row);
      continue;
    }
    const position = positions.get(row.__parentId) ?? 0;
    positions.set(row.__parentId, position + 1);
    const product = products.get(row.__parentId);
    if (!product) continue; // parent always precedes children in bulk output
    images.push(
      ...toProductImages({
        id: product.id,
        title: product.title,
        vendor: product.vendor,
        productType: product.productType,
        media: { nodes: [...Array(position).fill({}), row] },
      }),
    );
  }
  return images;
}

/** Fetch the images of specific products by id (for the Optimize page). */
export async function getProductImages(
  admin: AdminClient,
  productIds: string[],
): Promise<ProductImage[]> {
  if (productIds.length === 0) return [];
  const data = await gql<{ nodes: Array<ProductNode | null> }>(
    admin,
    `query ProductsByIds($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on Product {
          id
          title
          vendor
          productType
          media(first: 50) { nodes { ${MEDIA_FIELDS} } }
        }
      }
    }`,
    { ids: productIds },
  );
  return data.nodes.flatMap((n) => (n && n.id ? toProductImages(n) : []));
}

/** One product's READY images plus the count of all image media (incl. still processing). */
export async function getProductImagesWithPending(
  admin: AdminClient,
  productId: string,
): Promise<{ images: ProductImage[]; totalImages: number }> {
  const data = await gql<{ product: ProductNode | null }>(
    admin,
    `query ProductMedia($id: ID!) {
      product(id: $id) {
        id
        title
        vendor
        productType
        media(first: 50) { nodes { ${MEDIA_FIELDS} } }
      }
    }`,
    { id: productId },
  );
  const product = data.product;
  if (!product) return { images: [], totalImages: 0 };
  const totalImages = (product.media?.nodes ?? []).filter(
    (m) => m.id?.includes("/MediaImage/") && m.status !== "FAILED",
  ).length;
  return { images: toProductImages(product), totalImages };
}
