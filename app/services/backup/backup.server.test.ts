import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupOriginal, loadBackup } from "./backup.server";
import { createBackupDriver } from "./index.server";
import { buildBackupKey, extensionForMime, sha256 } from "./keys";
import { LocalBackupDriver } from "./local-driver.server";

let dir: string;
let driver: LocalBackupDriver;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "chaching-backup-"));
  driver = new LocalBackupDriver(dir);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("LocalBackupDriver", () => {
  it("puts, gets, checks and deletes", async () => {
    const data = Buffer.from("hello");
    expect(await driver.exists("a/b.bin")).toBe(false);
    await driver.put("a/b.bin", data);
    expect(await driver.exists("a/b.bin")).toBe(true);
    expect((await driver.get("a/b.bin"))?.equals(data)).toBe(true);
    await driver.delete("a/b.bin");
    expect(await driver.get("a/b.bin")).toBeNull();
    await driver.delete("a/b.bin"); // idempotent
  });

  it("rejects path traversal", async () => {
    await expect(driver.put("../evil", Buffer.from("x"))).rejects.toThrow();
    await expect(driver.get("../../etc/passwd")).rejects.toThrow();
    await expect(driver.put("", Buffer.from("x"))).rejects.toThrow();
  });

  it("deletes everything under a prefix and counts objects", async () => {
    await driver.put("shop-a.myshopify.com/1/x.png", Buffer.from("1"));
    await driver.put("shop-a.myshopify.com/2/y.png", Buffer.from("2"));
    await driver.put("shop-b.myshopify.com/1/x.png", Buffer.from("3"));
    expect(await driver.deletePrefix("shop-a.myshopify.com/")).toBe(2);
    expect(await driver.exists("shop-a.myshopify.com/1/x.png")).toBe(false);
    expect(await driver.exists("shop-b.myshopify.com/1/x.png")).toBe(true);
    expect(await driver.deletePrefix("missing/")).toBe(0);
  });
});

describe("backupOriginal / loadBackup", () => {
  const meta = { shop: "s.myshopify.com", imageId: "img1", mimeType: "image/jpeg", filename: "IMG_1.jpg", alt: "old" };

  it("stores, verifies and reloads the original", async () => {
    const data = Buffer.from("original-bytes");
    const receipt = await backupOriginal(driver, data, meta);
    expect(receipt.key).toBe(`s.myshopify.com/img1/${sha256(data)}.jpg`);
    expect(receipt).toMatchObject({ bytes: data.length, filename: "IMG_1.jpg", alt: "old" });
    const loaded = await loadBackup(driver, receipt.key, receipt.sha256);
    expect(loaded.equals(data)).toBe(true);
  });

  it("detects corruption on load", async () => {
    const receipt = await backupOriginal(driver, Buffer.from("abc"), meta);
    await driver.put(receipt.key, Buffer.from("tampered"));
    await expect(loadBackup(driver, receipt.key, receipt.sha256)).rejects.toThrow(/corrupt/i);
  });

  it("fails and cleans up if the driver does not persist faithfully", async () => {
    const bad = {
      name: "bad",
      put: async () => undefined,
      get: async () => Buffer.from("different"),
      exists: async () => true,
      delete: async () => undefined,
      deletePrefix: async () => 0,
    };
    await expect(backupOriginal(bad, Buffer.from("abc"), meta)).rejects.toThrow(/verification failed/i);
  });

  it("reports a missing backup", async () => {
    await expect(loadBackup(driver, "nope/key.jpg", "x")).rejects.toThrow(/not found/i);
  });
});

describe("keys + factory", () => {
  it("sanitises key segments", () => {
    expect(buildBackupKey({ shop: "a/../b", imageId: "x y", sha256: "abc", extension: ".PNG" })).toBe(
      "a_.._b/x_y/abc.png",
    );
    expect(extensionForMime("image/png")).toBe("png");
    expect(extensionForMime("application/x")).toBe("bin");
  });
  it("selects drivers from env", () => {
    expect(createBackupDriver({ BACKUP_DRIVER: "local", BACKUP_LOCAL_DIR: dir }).name).toBe("local");
    expect(() => createBackupDriver({ BACKUP_DRIVER: "s3" })).toThrow(/not implemented/);
    expect(() => createBackupDriver({ BACKUP_DRIVER: "ftp" })).toThrow(/Unknown/);
  });
});
