import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../db.server", () => ({ default: {} }));
import { applyChargeStatus, isTestBilling, plansReturnUrl, toChargeGid } from "./billing.server";
import { createPrismaOptimizerStore, ensureMonthlyFreeCredits, getCreditPools, getSettings, grantPurchasedCredits } from "./store.server";

let db: PrismaClient;
let dir: string;
const SHOP = "bill.myshopify.com";

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "chaching-bill-"));
  db = new PrismaClient({ datasourceUrl: `file:${path.join(dir, "t.db")}` });
  const m = path.resolve("prisma/migrations");
  for (const name of readdirSync(m).sort()) {
    let sql: string;
    try { sql = readFileSync(path.join(m, name, "migration.sql"), "utf8"); } catch { continue; }
    for (const stmt of sql.split(";\n").map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(stmt);
  }
});
afterAll(async () => { await db.$disconnect(); rmSync(dir, { recursive: true, force: true }); });

describe("billing helpers", () => {
  it("test billing defaults on outside production and honours the flag", () => {
    expect(isTestBilling({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe(true);
    expect(isTestBilling({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(false);
    expect(isTestBilling({ NODE_ENV: "production", SHOPIFY_BILLING_TEST: "true" } as NodeJS.ProcessEnv)).toBe(true);
    expect(isTestBilling({ NODE_ENV: "development", SHOPIFY_BILLING_TEST: "false" } as NodeJS.ProcessEnv)).toBe(false);
  });
  it("builds the embedded return URL and charge GID", () => {
    expect(plansReturnUrl("chaching-dev-store.myshopify.com", "KEY")).toBe("https://admin.shopify.com/store/chaching-dev-store/apps/KEY/app/plans");
    expect(toChargeGid("123")).toBe("gid://shopify/AppPurchaseOneTime/123");
  });
});

describe("credit granting (sqlite)", () => {
  it("grants purchased credits exactly once per charge", async () => {
    await getSettings(SHOP, db);
    expect(await grantPurchasedCredits({ shop: SHOP, chargeId: "c1", credits: 1000 }, db)).toBe(true);
    expect(await grantPurchasedCredits({ shop: SHOP, chargeId: "c1", credits: 1000 }, db)).toBe(false);
    const pools = await getCreditPools(SHOP, db);
    expect(pools).toMatchObject({ free: 100, paid: 1000, total: 1100 });
  });

  it("confirming the same ACTIVE charge twice (reload / double return) credits once", async () => {
    const gid = "gid://shopify/AppPurchaseOneTime/77";
    await db.purchase.create({ data: { shop: SHOP, chargeId: gid, plan: "medium", credits: 10000, price: 39 } });
    const before = (await getCreditPools(SHOP, db)).paid;
    const [a, b] = await Promise.all([
      applyChargeStatus({ shop: SHOP, chargeId: gid, chargeStatus: "ACTIVE" }, db),
      applyChargeStatus({ shop: SHOP, chargeId: gid, chargeStatus: "ACTIVE" }, db),
    ]);
    expect([a.status, b.status].sort()).toEqual(["already-credited", "credited"]);
    expect((await getCreditPools(SHOP, db)).paid).toBe(before + 10000);
    expect((await db.purchase.findUnique({ where: { chargeId: gid } }))?.status).toBe("ACTIVE");
  });

  it("does not credit declined charges or another shop's charge", async () => {
    const gid = "gid://shopify/AppPurchaseOneTime/88";
    await db.purchase.create({ data: { shop: SHOP, chargeId: gid, plan: "basic", credits: 1000, price: 15 } });
    expect(await applyChargeStatus({ shop: SHOP, chargeId: gid, chargeStatus: "DECLINED" }, db)).toEqual({ status: "not-active", chargeStatus: "DECLINED" });
    expect(await applyChargeStatus({ shop: "evil.myshopify.com", chargeId: gid, chargeStatus: "ACTIVE" }, db)).toEqual({ status: "unknown-charge" });
  });

  it("spends free credits first and tops free back up to 100 monthly, once", async () => {
    const shop = "month.myshopify.com";
    await getSettings(shop, db);
    await grantPurchasedCredits({ shop, chargeId: "m1", credits: 50 }, db);
    const store = createPrismaOptimizerStore(db);
    for (let i = 0; i < 30; i++) await store.spendCredit(shop, "img", null);
    expect(await getCreditPools(shop, db)).toMatchObject({ free: 70, paid: 50 });

    const nextMonth = new Date(Date.UTC(2099, 0, 15));
    await ensureMonthlyFreeCredits(shop, db, nextMonth);
    await ensureMonthlyFreeCredits(shop, db, nextMonth);
    expect(await getCreditPools(shop, db, nextMonth)).toMatchObject({ free: 100, paid: 50, total: 150 });

    for (let i = 0; i < 120; i++) await store.spendCredit(shop, "img", null);
    expect(await getCreditPools(shop, db, nextMonth)).toMatchObject({ free: 0, paid: 30 });
  });
});
