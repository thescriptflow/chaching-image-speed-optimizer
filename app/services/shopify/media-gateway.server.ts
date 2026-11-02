import { assertNoUserErrors, gql, type AdminClient, type UserError } from "./graphql";

export interface ReadyFile {
  id: string;
  url: string;
  width: number | null;
  height: number | null;
  /** Bytes as stored by Shopify; null when Shopify does not report it. */
  fileSize: number | null;
}

export interface MediaLayout {
  /** Product media ids in display order. */
  mediaIds: string[];
  /** Variant -> media currently assigned (one image max per variant). */
  variants: Array<{ variantId: string; mediaId: string | null }>;
}

/**
 * Everything the swap flow needs from Shopify. The real implementation talks
 * GraphQL; tests use an in-memory fake.
 */
export interface MediaGateway {
  /** Staged upload; returns the staged `resourceUrl`. */
  uploadImage(args: { filename: string; mimeType: string; data: Buffer }): Promise<string>;
  /** Create a Shopify file from a staged upload. Returns the MediaImage id. */
  createImageFile(args: { resourceUrl: string; filename: string; alt: string }): Promise<string>;
  /** Poll until the file is READY; throws on FAILED or timeout. */
  waitUntilReady(fileId: string): Promise<ReadyFile>;
  attachToProduct(fileId: string, productId: string): Promise<void>;
  /** Removes the product reference (the file itself stays in Files). */
  detachFromProduct(fileId: string, productId: string): Promise<void>;
  getLayout(productId: string): Promise<MediaLayout>;
  moveMedia(productId: string, mediaId: string, newPosition: number): Promise<void>;
  /** Re-point a variant from one media to another. */
  replaceVariantMedia(args: {
    productId: string;
    variantId: string;
    fromMediaId: string | null;
    toMediaId: string;
  }): Promise<void>;
  setAlt(fileId: string, alt: string): Promise<void>;
}

export interface GatewayOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Poll attempts while waiting for READY. Default 30 (about 1 minute). */
  readyAttempts?: number;
  readyIntervalMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class GraphqlMediaGateway implements MediaGateway {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly readyAttempts: number;
  private readonly readyIntervalMs: number;

  constructor(
    private readonly admin: AdminClient,
    options: GatewayOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.readyAttempts = options.readyAttempts ?? 30;
    this.readyIntervalMs = options.readyIntervalMs ?? 2000;
  }

  async uploadImage({ filename, mimeType, data }: { filename: string; mimeType: string; data: Buffer }) {
    const res = await gql<{
      stagedUploadsCreate: {
        stagedTargets: Array<{
          url: string;
          resourceUrl: string;
          parameters: Array<{ name: string; value: string }>;
        }>;
        userErrors: UserError[];
      };
    }>(
      this.admin,
      `mutation StageUpload($input: [StagedUploadInput!]!) {
        stagedUploadsCreate(input: $input) {
          stagedTargets { url resourceUrl parameters { name value } }
          userErrors { field message }
        }
      }`,
      {
        input: [
          {
            filename,
            mimeType,
            httpMethod: "POST",
            resource: "IMAGE",
            fileSize: String(data.length),
          },
        ],
      },
    );
    assertNoUserErrors("stagedUploadsCreate", res.stagedUploadsCreate.userErrors);
    const target = res.stagedUploadsCreate.stagedTargets[0];
    if (!target) throw new Error("Shopify returned no staged upload target");

    // Parameters must come first and the file last, as required by the storage backend.
    const form = new FormData();
    for (const p of target.parameters) form.append(p.name, p.value);
    form.append("file", new Blob([new Uint8Array(data)], { type: mimeType }), filename);
    const upload = await this.fetchImpl(target.url, { method: "POST", body: form });
    if (!upload.ok) {
      throw new Error(`Staged upload failed with HTTP ${upload.status}`);
    }
    return target.resourceUrl;
  }

  async createImageFile({ resourceUrl, filename, alt }: { resourceUrl: string; filename: string; alt: string }) {
    const res = await gql<{
      fileCreate: { files: Array<{ id: string }> | null; userErrors: UserError[] };
    }>(
      this.admin,
      `mutation CreateImageFile($files: [FileCreateInput!]!) {
        fileCreate(files: $files) {
          files { id fileStatus }
          userErrors { field message code }
        }
      }`,
      {
        files: [
          {
            originalSource: resourceUrl,
            filename,
            alt,
            contentType: "IMAGE",
            // Keep names SEO-friendly but never fail the job because a name already exists.
            duplicateResolutionMode: "APPEND_UUID",
          },
        ],
      },
    );
    assertNoUserErrors("fileCreate", res.fileCreate.userErrors);
    const id = res.fileCreate.files?.[0]?.id;
    if (!id) throw new Error("fileCreate returned no file");
    return id;
  }

  async waitUntilReady(fileId: string): Promise<ReadyFile> {
    for (let attempt = 1; attempt <= this.readyAttempts; attempt++) {
      const res = await gql<{
        node: {
          id: string;
          fileStatus: string;
          fileErrors?: Array<{ message: string }>;
          image?: { url: string; width?: number | null; height?: number | null } | null;
          originalSource?: { fileSize?: number | null } | null;
        } | null;
      }>(
        this.admin,
        `query FileStatus($id: ID!) {
          node(id: $id) {
            ... on MediaImage {
              id
              fileStatus
              fileErrors { message }
              image { url width height }
              originalSource { fileSize }
            }
          }
        }`,
        { id: fileId },
      );
      const node = res.node;
      if (!node) throw new Error("Uploaded file disappeared before it was ready");
      if (node.fileStatus === "FAILED") {
        throw new Error(
          `Shopify failed to process the image: ${node.fileErrors?.map((e) => e.message).join("; ") || "unknown error"}`,
        );
      }
      if (node.fileStatus === "READY" && node.image?.url) {
        return {
          id: node.id,
          url: node.image.url,
          width: node.image.width ?? null,
          height: node.image.height ?? null,
          fileSize: node.originalSource?.fileSize ?? null,
        };
      }
      await this.sleep(this.readyIntervalMs);
    }
    throw new Error("Timed out waiting for Shopify to process the image");
  }

  private async fileUpdate(file: Record<string, unknown>) {
    const res = await gql<{ fileUpdate: { userErrors: UserError[] } }>(
      this.admin,
      `mutation UpdateFile($files: [FileUpdateInput!]!) {
        fileUpdate(files: $files) {
          files { id }
          userErrors { field message code }
        }
      }`,
      { files: [file] },
    );
    assertNoUserErrors("fileUpdate", res.fileUpdate.userErrors);
  }

  attachToProduct(fileId: string, productId: string) {
    return this.fileUpdate({ id: fileId, referencesToAdd: [productId] });
  }

  detachFromProduct(fileId: string, productId: string) {
    return this.fileUpdate({ id: fileId, referencesToRemove: [productId] });
  }

  /** Update alt text and/or filename of an existing file (extension must stay the same). */
  updateMetadata(fileId: string, patch: { alt?: string; filename?: string }) {
    return this.fileUpdate({ id: fileId, ...patch });
  }

  setAlt(fileId: string, alt: string) {
    return this.fileUpdate({ id: fileId, alt });
  }

  async getLayout(productId: string): Promise<MediaLayout> {
    const res = await gql<{
      product: {
        media: { nodes: Array<{ id?: string }> };
        variants: { nodes: Array<{ id: string; media: { nodes: Array<{ id: string }> } }> };
      } | null;
    }>(
      this.admin,
      `query ProductMediaLayout($id: ID!) {
        product(id: $id) {
          media(first: 250) { nodes { id } }
          variants(first: 250) { nodes { id media(first: 1) { nodes { id } } } }
        }
      }`,
      { id: productId },
    );
    if (!res.product) throw new Error("Product no longer exists");
    return {
      mediaIds: res.product.media.nodes.map((n) => n.id).filter((id): id is string => !!id),
      variants: res.product.variants.nodes.map((v) => ({
        variantId: v.id,
        mediaId: v.media.nodes[0]?.id ?? null,
      })),
    };
  }

  async moveMedia(productId: string, mediaId: string, newPosition: number) {
    const res = await gql<{ productReorderMedia: { mediaUserErrors: UserError[] } }>(
      this.admin,
      `mutation ReorderMedia($id: ID!, $moves: [MoveInput!]!) {
        productReorderMedia(id: $id, moves: $moves) {
          job { id }
          mediaUserErrors { field message code }
        }
      }`,
      { id: productId, moves: [{ id: mediaId, newPosition: String(newPosition) }] },
    );
    assertNoUserErrors("productReorderMedia", res.productReorderMedia.mediaUserErrors);
  }

  async replaceVariantMedia(args: {
    productId: string;
    variantId: string;
    fromMediaId: string | null;
    toMediaId: string;
  }) {
    if (args.fromMediaId) {
      const det = await gql<{ productVariantDetachMedia: { userErrors: UserError[] } }>(
        this.admin,
        `mutation DetachVariantMedia($productId: ID!, $variantMedia: [ProductVariantDetachMediaInput!]!) {
          productVariantDetachMedia(productId: $productId, variantMedia: $variantMedia) {
            userErrors { field message code }
          }
        }`,
        {
          productId: args.productId,
          variantMedia: [{ variantId: args.variantId, mediaIds: [args.fromMediaId] }],
        },
      );
      assertNoUserErrors("productVariantDetachMedia", det.productVariantDetachMedia.userErrors);
    }
    const app = await gql<{ productVariantAppendMedia: { userErrors: UserError[] } }>(
      this.admin,
      `mutation AppendVariantMedia($productId: ID!, $variantMedia: [ProductVariantAppendMediaInput!]!) {
        productVariantAppendMedia(productId: $productId, variantMedia: $variantMedia) {
          userErrors { field message code }
        }
      }`,
      {
        productId: args.productId,
        variantMedia: [{ variantId: args.variantId, mediaIds: [args.toMediaId] }],
      },
    );
    assertNoUserErrors("productVariantAppendMedia", app.productVariantAppendMedia.userErrors);
  }
}
