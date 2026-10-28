import path from "node:path";
import { LocalBackupDriver } from "./local-driver.server";
import type { BackupDriver } from "./types";

let driver: BackupDriver | undefined;

/**
 * Select the backup driver from the environment.
 *   BACKUP_DRIVER=local (default)  BACKUP_LOCAL_DIR=./.backups
 *   BACKUP_DRIVER=s3               (S3/R2 - not implemented yet)
 */
export function createBackupDriver(env: NodeJS.ProcessEnv = process.env): BackupDriver {
  const kind = (env.BACKUP_DRIVER ?? "local").toLowerCase();
  if (kind === "local") {
    return new LocalBackupDriver(env.BACKUP_LOCAL_DIR ?? path.resolve(".backups"));
  }
  if (kind === "s3" || kind === "r2") {
    throw new Error(
      "BACKUP_DRIVER=s3 is not implemented yet. Implement BackupDriver (app/services/backup/types.ts) with an S3-compatible client.",
    );
  }
  throw new Error(`Unknown BACKUP_DRIVER "${kind}"`);
}

export function getBackupDriver(): BackupDriver {
  driver ??= createBackupDriver();
  return driver;
}

export type { BackupDriver } from "./types";
