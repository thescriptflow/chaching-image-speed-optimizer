import type { BackupDriver } from "./types";
import { buildBackupKey, extensionForMime, sha256 } from "./keys";

export interface BackupMeta {
  shop: string;
  imageId: string;
  mimeType: string;
  filename: string;
  alt?: string | null;
}

export interface BackupReceipt {
  key: string;
  sha256: string;
  bytes: number;
  mimeType: string;
  filename: string;
  alt: string | null;
}

/**
 * Store the original bytes and read them back to verify integrity before
 * returning. Callers must not modify the live image until this resolves.
 */
export async function backupOriginal(
  driver: BackupDriver,
  data: Buffer,
  meta: BackupMeta,
): Promise<BackupReceipt> {
  const digest = sha256(data);
  const key = buildBackupKey({
    shop: meta.shop,
    imageId: meta.imageId,
    sha256: digest,
    extension: extensionForMime(meta.mimeType),
  });
  await driver.put(key, data, { contentType: meta.mimeType });
  const back = await driver.get(key);
  if (!back || back.length !== data.length || sha256(back) !== digest) {
    await driver.delete(key).catch(() => undefined);
    throw new Error("Backup verification failed: stored bytes do not match the original");
  }
  return {
    key,
    sha256: digest,
    bytes: data.length,
    mimeType: meta.mimeType,
    filename: meta.filename,
    alt: meta.alt ?? null,
  };
}

/** Load a backup and verify its checksum. */
export async function loadBackup(
  driver: BackupDriver,
  key: string,
  expectedSha256: string,
): Promise<Buffer> {
  const data = await driver.get(key);
  if (!data) throw new Error("Backup not found in storage");
  if (sha256(data) !== expectedSha256) throw new Error("Backup is corrupted (checksum mismatch)");
  return data;
}
