import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../db.server", () => ({
  get default() {
    return holder.db;
  },
}));
import { processSuggestion } from "./ai-alt.server";
import { getCreditBalance, spendCreditsOnce } from "./store.server";

let db: PrismaClient;
let dir: string;
const SHOP = "ai.myshopify.com";
const ctx = { productTitle: "Blue Mug", vendor: "Acme" };

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "chaching-ai-"));
  db = new PrismaClient({ datasourceUrl: `file:${path.join(dir, "t.db")}` });
  holder.db = db;
  const m = path.resolve("prisma/migrations");
  for (const name of readdirSync(m).sort()) {
    let sql: string;
    try { sql = readFileSync(path.join(m, name, "migration.sql"), "utf8"); } catch { continue; }
    for (const stmt of sql.split(";\n").map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(stmt);
  }
});
afterAll(async () => { await db.$disconnect(); rmSync(dir, { recursive: true, force: true }); });

const newRow = () =>
  db.altSuggestion.create({ data: { shop: SHOP, mediaId: `m${Math.random()}`, productId: "p", productTitle: "Blue Mug", imageUrl: "https://cdn/x.jpg" } });

describe("AI alt generation billing", () => {
  it("charges 1 credit on success, exactly once", async () => {
    const before = await getCreditBalance(SHOP, db);
    const row = await newRow();
    const deps = { generate: vi.fn(async () => "Blue ceramic mug on a wooden table"), charge: spendCreditsOnce };
    await processSuggestion(SHOP, row.id, "sk-test", ctx, deps);
    await processSuggestion(SHOP, row.id, "sk-test", ctx, deps); // second run is a no-op
    const after = await getCreditBalance(SHOP, db);
    expect(before - after).toBe(1);
    const saved = await db.altSuggestion.findUniqueOrThrow({ where: { id: row.id } });
    expect(saved).toMatchObject({ status: "pending", newAlt: "Blue ceramic mug on a wooden table", charged: 1 });
    expect(deps.generate).toHaveBeenCalledTimes(1);
    expect(await spendCreditsOnce({ shop: SHOP, refKey: `ai-alt:${row.id}`, reason: "ai_alt" }, db)).toBe(false);
  });

  it("does not charge when generation fails", async () => {
    const before = await getCreditBalance(SHOP, db);
    const row = await newRow();
    await processSuggestion(SHOP, row.id, "sk-test", ctx, {
      generate: async () => { throw new Error("OpenAI error (HTTP 500)"); },
      charge: spendCreditsOnce,
    });
    expect(await getCreditBalance(SHOP, db)).toBe(before);
    expect(await db.altSuggestion.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "failed", charged: 0 });
  });

  it("skips the API when out of credits", async () => {
    const bal = await getCreditBalance(SHOP, db);
    await db.creditLedger.create({ data: { shop: SHOP, delta: -bal, reason: "optimize" } });
    const row = await newRow();
    const generate = vi.fn(async () => "x");
    await processSuggestion(SHOP, row.id, "sk-test", ctx, { generate, charge: spendCreditsOnce });
    expect(generate).not.toHaveBeenCalled();
    expect(await db.altSuggestion.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "failed", error: "Out of credits" });
  });
});
