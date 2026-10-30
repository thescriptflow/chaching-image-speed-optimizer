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
const PROV = { provider: "gemini" as const, key: "AIza-test" };
const ctx = { productTitle: "Blue Mug", vendor: "Acme" };

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "chaching-ai-"));
  db = new PrismaClient({ datasourceUrl: `file:${path.join(dir, "t.db")}` });
  holder.db = db;
  await db.$queryRawUnsafe("PRAGMA busy_timeout = 10000");
  const m = path.resolve("prisma/migrations");
  for (const name of readdirSync(m).sort()) {
    let sql: string;
    try { sql = readFileSync(path.join(m, name, "migration.sql"), "utf8"); } catch { continue; }
    for (const stmt of sql.split(";\n").map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(stmt);
  }
}, 30_000);
afterAll(async () => { await db.$disconnect(); rmSync(dir, { recursive: true, force: true }); });

const newRow = () =>
  db.altSuggestion.create({ data: { shop: SHOP, mediaId: `m${Math.random()}`, productId: "p", productTitle: "Blue Mug", imageUrl: "https://cdn/x.jpg" } });

describe("AI alt generation billing", () => {
  it("charges 1 credit on success, exactly once", async () => {
    const before = await getCreditBalance(SHOP, db);
    const row = await newRow();
    const deps = { generate: vi.fn(async () => "Blue ceramic mug on a wooden table"), charge: spendCreditsOnce };
    await processSuggestion(SHOP, row.id, PROV, ctx, deps);
    await processSuggestion(SHOP, row.id, PROV, ctx, deps); // second run is a no-op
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
    await processSuggestion(SHOP, row.id, PROV, ctx, {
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
    await processSuggestion(SHOP, row.id, PROV, ctx, { generate, charge: spendCreditsOnce });
    expect(generate).not.toHaveBeenCalled();
    expect(await db.altSuggestion.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "failed", error: "Out of credits" });
  });
});

import { generateAltWithGemini } from "./ai-alt.server";

describe("generateAltWithGemini", () => {
  it("downloads the 512px image, sends it inline and returns cleaned alt", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith("https://cdn")) return new Response(Buffer.from("img"), { headers: { "content-type": "image/webp" } });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '"Blue mug on oak table"' }] } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const alt = await generateAltWithGemini("AIza-k", "https://cdn/x.jpg?v=2", ctx, fake);
    expect(alt).toBe("Blue mug on oak table");
    expect(calls[0].url).toBe("https://cdn/x.jpg?v=2&width=512");
    const sent = JSON.parse(String(calls[1].init?.body));
    expect(sent.contents[0].parts[0].inline_data).toEqual({ mime_type: "image/webp", data: Buffer.from("img").toString("base64") });
    expect((calls[1].init?.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIza-k");
  });
  it("throws a rate-limit error on 429", async () => {
    const fake = (async (url: string) =>
      url.startsWith("https://cdn")
        ? new Response("x", { headers: { "content-type": "image/jpeg" } })
        : new Response(JSON.stringify({ error: { message: "per minute" } }), { status: 429 })) as unknown as typeof fetch;
    await expect(generateAltWithGemini("k", "https://cdn/x.jpg", ctx, fake)).rejects.toThrow(/rate limit/);
  });
});

describe("Gemini key handling", () => {
  it("sends AQ. keys untouched in x-goog-api-key and falls back to ?key= on 401", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith("https://cdn")) return new Response("x", { headers: { "content-type": "image/jpeg" } });
      if (!url.includes("?key=")) return new Response(JSON.stringify({ error: { message: "ACCESS_TOKEN_TYPE_UNSUPPORTED" } }), { status: 401 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Blue mug" }] } }] }));
    }) as unknown as typeof fetch;
    expect(await generateAltWithGemini("  AQ.Ab12.cd-EF  ", "https://cdn/x.jpg", ctx, fake)).toBe("Blue mug");
    const h = calls[1].init?.headers as Record<string, string>;
    expect(h["x-goog-api-key"]).toBe("AQ.Ab12.cd-EF");
    expect(h.Authorization).toBeUndefined();
    expect(calls[2].url).toMatch(/\?key=AQ\.Ab12\.cd-EF$/);
  });
  it("shows Google's own error text when both ways fail", async () => {
    const fake = (async (url: string) =>
      url.startsWith("https://cdn")
        ? new Response("x", { headers: { "content-type": "image/jpeg" } })
        : new Response(JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } }), { status: 400 })) as unknown as typeof fetch;
    await expect(generateAltWithGemini("AQ.bad", "https://cdn/x.jpg", ctx, fake)).rejects.toThrow(/HTTP 400\): API key not valid\. Please pass a valid API key\./);
  });
});
