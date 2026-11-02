import { describeError } from "../../lib/errors";
import type { MediaGateway, ReadyFile } from "./media-gateway.server";

export interface SwapArgs {
  productId: string;
  /** The media currently on the product that is being replaced. */
  oldMediaId: string;
  data: Buffer;
  filename: string;
  mimeType: string;
  alt: string;
  /** Dimensions the new file must have (verify step). Optional. */
  expectedWidth?: number | null;
  expectedHeight?: number | null;
  sleep?: (ms: number) => Promise<void>;
}

export interface SwapResult {
  newMediaId: string;
  ready: ReadyFile;
  /** Non-fatal problems (e.g. could not reorder). */
  warnings: string[];
}

export class SwapError extends Error {
  constructor(
    message: string,
    /** True when the product was left exactly as before. */
    readonly rolledBack: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "SwapError";
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Replace one product image with new bytes, safely.
 *
 *  1. Upload the new file and wait until Shopify reports it READY (verify:
 *     size and dimensions must match what we sent).
 *  2. Attach it to the product, put it in the old image's position and give it
 *     to the variants that used the old image.
 *  3. Verify the product now shows the new media.
 *  4. Only then detach the old media from the product. The old file is never
 *     deleted: it stays in the store's Files, and the bytes are backed up.
 *
 * If anything fails before step 4 the new media is detached and the variants
 * are pointed back, so the product ends up exactly as it started.
 */
export async function swapProductMedia(gw: MediaGateway, args: SwapArgs): Promise<SwapResult> {
  const sleep = args.sleep ?? defaultSleep;
  const warnings: string[] = [];

  const before = await gw.getLayout(args.productId);
  const position = before.mediaIds.indexOf(args.oldMediaId);
  if (position === -1) {
    throw new SwapError("The original image is no longer attached to this product", true);
  }
  const variantsUsingOld = before.variants.filter((v) => v.mediaId === args.oldMediaId);

  // Step 1: upload + verify the new file. Nothing on the product has changed yet.
  let newId: string;
  let ready: ReadyFile;
  try {
    const resourceUrl = await gw.uploadImage({
      filename: args.filename,
      mimeType: args.mimeType,
      data: args.data,
    });
    newId = await gw.createImageFile({ resourceUrl, filename: args.filename, alt: args.alt });
    ready = await gw.waitUntilReady(newId);
    verifyReadyFile(ready, args);
  } catch (err) {
    throw new SwapError(`Upload failed: ${messageOf(err)}`, true, { cause: err });
  }

  // Step 2: wire the new media into the product.
  let attached = false;
  const switchedVariants: string[] = [];
  const rollback = async () => {
    for (const variantId of switchedVariants) {
      await gw
        .replaceVariantMedia({
          productId: args.productId,
          variantId,
          fromMediaId: newId,
          toMediaId: args.oldMediaId,
        })
        .catch(() => undefined);
    }
    if (attached) await gw.detachFromProduct(newId, args.productId).catch(() => undefined);
  };

  try {
    await gw.attachToProduct(newId, args.productId);
    attached = true;
    await waitForMediaOnProduct(gw, args.productId, newId, sleep);

    try {
      await gw.moveMedia(args.productId, newId, position);
    } catch (err) {
      warnings.push(`Could not restore image position: ${messageOf(err)}`);
    }

    for (const v of variantsUsingOld) {
      await gw.replaceVariantMedia({
        productId: args.productId,
        variantId: v.variantId,
        fromMediaId: args.oldMediaId,
        toMediaId: newId,
      });
      switchedVariants.push(v.variantId);
    }

    // Step 3: verify the product now has the new media and the variants use it.
    const after = await gw.getLayout(args.productId);
    if (!after.mediaIds.includes(newId)) {
      throw new Error("New image is not on the product after attach");
    }
    for (const v of variantsUsingOld) {
      const now = after.variants.find((x) => x.variantId === v.variantId);
      if (now?.mediaId !== newId) {
        throw new Error("A variant did not pick up the new image");
      }
    }
  } catch (err) {
    await rollback();
    throw new SwapError(`Replace failed and was rolled back: ${messageOf(err)}`, true, { cause: err });
  }

  // Step 4: archive the old image (detach only; the file is kept in Files).
  try {
    await gw.detachFromProduct(args.oldMediaId, args.productId);
  } catch (err) {
    warnings.push(`Optimized image is live, but the old image is still on the product: ${messageOf(err)}`);
  }

  return { newMediaId: newId, ready, warnings };
}

function verifyReadyFile(ready: ReadyFile, args: SwapArgs) {
  if (ready.fileSize != null && ready.fileSize !== args.data.length) {
    throw new Error(`Stored size ${ready.fileSize} does not match uploaded size ${args.data.length}`);
  }
  if (args.expectedWidth && ready.width && ready.width !== args.expectedWidth) {
    throw new Error("Stored image width does not match");
  }
  if (args.expectedHeight && ready.height && ready.height !== args.expectedHeight) {
    throw new Error("Stored image height does not match");
  }
}

async function waitForMediaOnProduct(
  gw: MediaGateway,
  productId: string,
  mediaId: string,
  sleep: (ms: number) => Promise<void>,
) {
  for (let i = 0; i < 10; i++) {
    const layout = await gw.getLayout(productId);
    if (layout.mediaIds.includes(mediaId)) return;
    await sleep(1000);
  }
  throw new Error("Timed out waiting for the new image to appear on the product");
}

function messageOf(err: unknown): string {
  return describeError(err);
}
