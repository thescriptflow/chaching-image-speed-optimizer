import { IMAGE_STATUS } from "../lib/constants";
import {
  filenameFromUrl,
  renderAltText,
  renderFilename,
  withExtension,
} from "../lib/templates";
import { backupOriginal, loadBackup, type BackupReceipt } from "./backup/backup.server";
import type { BackupDriver } from "./backup/types";
import { optimizeToWebp } from "./image-processing.server";
import type { MediaGateway } from "./shopify/media-gateway.server";
import { swapProductMedia } from "./shopify/swap-media.server";

export interface ImageRow {
  id: string;
  shop: string;
  productId: string;
  mediaId: string;
  originalMediaId: string | null;
  productTitle: string;
  originalUrl: string;
  mimeType: string | null;
  originalAlt: string | null;
}

export interface ImagePatch {
  status?: string;
  skipReason?: string | null;
  error?: string | null;
  mediaId?: string;
  originalMediaId?: string | null;
  optimizedUrl?: string | null;
  originalBytes?: number | null;
  optimizedBytes?: number | null;
  width?: number | null;
  height?: number | null;
  backupKey?: string | null;
  originalFilename?: string | null;
  originalAlt?: string | null;
}

export interface StoredBackup {
  id: string;
  key: string;
  sha256: string;
  mimeType: string;
  filename: string;
  alt: string | null;
}

/** Persistence the pipeline needs. Implemented with Prisma in store.server.ts. */
export interface OptimizerStore {
  updateImage(id: string, patch: ImagePatch): Promise<void>;
  recordBackup(imageId: string, shop: string, driver: string, receipt: BackupReceipt): Promise<void>;
  /** Most recent backup that has not been restored yet. */
  getLatestBackup(imageId: string): Promise<StoredBackup | null>;
  markBackupRestored(backupId: string): Promise<void>;
  getCreditBalance(shop: string): Promise<number>;
  spendCredit(shop: string, imageId: string, jobId?: string | null): Promise<void>;
  refundCredit(shop: string, imageId: string, jobId?: string | null): Promise<void>;
}

export interface OptimizerDeps {
  store: OptimizerStore;
  backup: BackupDriver;
  media: MediaGateway;
  fetchBytes: (url: string) => Promise<Buffer>;
}

export interface OptimizeSettings {
  quality: number;
  lossless: boolean;
  minBytes: number;
  maxDimension: number;
  applyAltText: boolean;
  applyFilename: boolean;
  altTemplate: string;
  filenameTemplate: string;
}

export interface ProductContext {
  vendor: string;
  productType: string;
  /** 1-based image number within the product (for {index}). */
  index: number;
}

export type OptimizeOutcome =
  | {
      status: "optimized";
      originalBytes: number;
      optimizedBytes: number;
      newMediaId: string;
      warnings: string[];
    }
  | { status: "skipped"; reason: string; originalBytes?: number }
  | { status: "failed"; error: string };

export const NO_CREDITS = "no-credits";

/** Default network fetch. Asks for the original format, not a CDN-converted one. */
export async function fetchImageBytes(url: string): Promise<Buffer> {
  const res = await fetch(url, {
    headers: { Accept: "image/png,image/jpeg;q=0.9,*/*;q=0.5" },
  });
  if (!res.ok) throw new Error(`Could not download image (HTTP ${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

const MIME_BY_FORMAT = { jpeg: "image/jpeg", png: "image/png" } as const;

/**
 * Optimize one image end to end, safe by default:
 * download -> process -> back up (verified) -> swap on Shopify (verified,
 * rolled back on failure). The live image is only touched after the backup is
 * verified, and the original is never deleted.
 */
export async function optimizeImage(
  deps: OptimizerDeps,
  image: ImageRow,
  settings: OptimizeSettings,
  product: ProductContext,
  options: { jobId?: string | null } = {},
): Promise<OptimizeOutcome> {
  const { store } = deps;
  const fail = async (error: string): Promise<OptimizeOutcome> => {
    await store.updateImage(image.id, { status: IMAGE_STATUS.FAILED, error });
    return { status: "failed", error };
  };

  try {
    if ((await store.getCreditBalance(image.shop)) < 1) {
      return { status: "skipped", reason: NO_CREDITS };
    }

    const original = await deps.fetchBytes(image.originalUrl);
    const result = await optimizeToWebp(original, {
      quality: settings.quality,
      lossless: settings.lossless,
      minBytes: settings.minBytes,
      maxDimension: settings.maxDimension,
    });

    const originalFilename = filenameFromUrl(image.originalUrl);
    const templateCtx = {
      product_title: image.productTitle,
      vendor: product.vendor,
      product_type: product.productType,
      index: product.index,
    };

    if (result.status === "skipped") {
      await store.updateImage(image.id, {
        status: IMAGE_STATUS.SKIPPED,
        skipReason: result.reason,
        error: null,
        originalBytes: result.originalBytes,
      });
      // Alt text is independent of compression: still apply it when asked.
      if (settings.applyAltText && result.reason !== "invalid-image") {
        const alt = renderAltText(settings.altTemplate, templateCtx);
        if (alt && alt !== (image.originalAlt ?? "")) {
          await deps.media.setAlt(image.mediaId, alt);
        }
      }
      return { status: "skipped", reason: result.reason, originalBytes: result.originalBytes };
    }

    const sourceMime = image.mimeType ?? MIME_BY_FORMAT[result.sourceFormat];
    const newFilename = settings.applyFilename
      ? renderFilename(settings.filenameTemplate, templateCtx, {
          extension: "webp",
          fallback: image.productTitle,
        })
      : withExtension(originalFilename || "image", "webp");
    const newAlt = settings.applyAltText
      ? renderAltText(settings.altTemplate, templateCtx)
      : (image.originalAlt ?? "");

    await store.updateImage(image.id, {
      status: IMAGE_STATUS.OPTIMIZING,
      error: null,
      skipReason: null,
    });

    // 1. Back up the original and verify it before touching Shopify.
    const receipt = await backupOriginal(deps.backup, original, {
      shop: image.shop,
      imageId: image.id,
      mimeType: sourceMime,
      filename: originalFilename || "image",
      alt: image.originalAlt,
    });
    await store.recordBackup(image.id, image.shop, deps.backup.name, receipt);
    await store.updateImage(image.id, {
      backupKey: receipt.key,
      originalFilename: originalFilename || null,
      originalAlt: image.originalAlt,
      originalBytes: result.originalBytes,
    });

    // 2. Replace on Shopify (verify + rollback inside).
    const swap = await swapProductMedia(deps.media, {
      productId: image.productId,
      oldMediaId: image.mediaId,
      data: result.buffer,
      filename: newFilename,
      mimeType: result.mimeType,
      alt: newAlt,
      expectedWidth: result.width,
      expectedHeight: result.height,
    });

    await store.updateImage(image.id, {
      status: IMAGE_STATUS.OPTIMIZED,
      error: null,
      skipReason: null,
      mediaId: swap.newMediaId,
      originalMediaId: image.originalMediaId ?? image.mediaId,
      optimizedUrl: swap.ready.url,
      optimizedBytes: result.optimizedBytes,
      width: result.width,
      height: result.height,
    });
    await store.spendCredit(image.shop, image.id, options.jobId);

    return {
      status: "optimized",
      originalBytes: result.originalBytes,
      optimizedBytes: result.optimizedBytes,
      newMediaId: swap.newMediaId,
      warnings: swap.warnings,
    };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

/** Put the backed-up original back on the product (per-image revert). */
export async function restoreImage(
  deps: OptimizerDeps,
  image: ImageRow,
  options: { jobId?: string | null } = {},
): Promise<{ status: "restored"; newMediaId: string; warnings: string[] } | { status: "failed"; error: string }> {
  const { store } = deps;
  try {
    const backup = await store.getLatestBackup(image.id);
    if (!backup) throw new Error("No backup is available for this image");
    const data = await loadBackup(deps.backup, backup.key, backup.sha256);

    const swap = await swapProductMedia(deps.media, {
      productId: image.productId,
      oldMediaId: image.mediaId,
      data,
      filename: backup.filename,
      mimeType: backup.mimeType,
      alt: backup.alt ?? "",
    });

    await store.updateImage(image.id, {
      status: IMAGE_STATUS.RESTORED,
      error: null,
      mediaId: swap.newMediaId,
      optimizedUrl: null,
      optimizedBytes: null,
    });
    await store.markBackupRestored(backup.id);
    // Restoring never refunds: the credit paid for a completed optimization.
    return { status: "restored", newMediaId: swap.newMediaId, warnings: swap.warnings };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await store.updateImage(image.id, { error });
    return { status: "failed", error };
  }
}
