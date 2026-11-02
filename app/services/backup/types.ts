/**
 * Storage abstraction for backed-up original images.
 *
 * Implementations must be safe to call concurrently and must never expose
 * data across shops: keys are always namespaced by shop (see `buildBackupKey`).
 * The interface is deliberately small so an S3 / Cloudflare R2 driver (any
 * S3-compatible endpoint) can be added later without touching callers.
 */
export interface BackupDriver {
  /** Driver name stored in the DB (e.g. "local", "s3"). */
  readonly name: string;
  put(key: string, data: Buffer, meta?: { contentType?: string }): Promise<void>;
  /** Returns null when the key does not exist. */
  get(key: string): Promise<Buffer | null>;
  exists(key: string): Promise<boolean>;
  /** Deleting a missing key is not an error. */
  delete(key: string): Promise<void>;
  /** Delete every object whose key starts with `prefix` (shop erasure). */
  deletePrefix(prefix: string): Promise<number>;
}

/** Configuration for the future S3/R2 driver. Not implemented yet. */
export interface S3DriverConfig {
  endpoint: string; // e.g. https://<account>.r2.cloudflarestorage.com
  region: string; // "auto" for R2
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}
