import { describe, expect, it } from "vitest";
import { eraseShopData, type ShopDataDb } from "./shop-data.server";

describe("eraseShopData", () => {
  it("removes storage objects and every table for the shop only", async () => {
    const calls: string[] = [];
    const table = (name: string) => ({
      deleteMany: async (a: { where: { shop: string } }) => {
        calls.push(`${name}:${a.where.shop}`);
        return { count: 0 };
      },
    });
    const db: ShopDataDb = {
      backup: table("backup"), imageRecord: table("imageRecord"), job: table("job"),
      creditLedger: table("creditLedger"), purchase: table("purchase"), shopSettings: table("shopSettings"), session: table("session"),
    };
    const driver = {
      name: "m", put: async () => undefined, get: async () => null, exists: async () => false, delete: async () => undefined,
      deletePrefix: async (p: string) => { calls.push(`storage:${p}`); return 0; },
    };
    await eraseShopData(db, driver, "a.myshopify.com");
    expect(calls).toEqual([
      "storage:a.myshopify.com/",
      "backup:a.myshopify.com", "imageRecord:a.myshopify.com", "job:a.myshopify.com",
      "creditLedger:a.myshopify.com", "purchase:a.myshopify.com", "shopSettings:a.myshopify.com", "session:a.myshopify.com",
    ]);
  });
});
