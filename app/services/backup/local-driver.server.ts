import { promises as fs } from "node:fs";
import path from "node:path";
import type { BackupDriver } from "./types";

/**
 * Filesystem driver for development and single-node deployments. Not suitable
 * for multi-instance hosting (use the S3/R2 driver there).
 */
export class LocalBackupDriver implements BackupDriver {
  readonly name = "local";
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  /** Resolve a key to an absolute path, refusing anything outside the root. */
  private resolve(key: string): string {
    if (!key || key.includes("\0")) throw new Error("Invalid backup key");
    const full = path.resolve(this.root, key);
    if (full !== this.root && !full.startsWith(this.root + path.sep)) {
      throw new Error("Invalid backup key: path escapes backup root");
    }
    if (full === this.root) throw new Error("Invalid backup key");
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const file = this.resolve(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    // Write to a temp file first so a crash never leaves a truncated backup.
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.resolve(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.resolve(key));
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.resolve(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<number> {
    const dir = this.resolve(prefix.replace(/\/+$/, ""));
    let count = 0;
    const walk = async (d: string) => {
      let entries: import("node:fs").Dirent[];
      try {
        entries = await fs.readdir(d, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
        throw err;
      }
      for (const e of entries) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else count++;
      }
    };
    await walk(dir);
    await fs.rm(dir, { recursive: true, force: true });
    return count;
  }
}
