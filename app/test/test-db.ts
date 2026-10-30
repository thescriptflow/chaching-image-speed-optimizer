/**
 * Throw-away PostgreSQL schema for DB integration tests, built from the real migration files
 * (so schema drift is caught). Set TEST_DATABASE_URL to any Postgres you can write to, e.g.
 *   TEST_DATABASE_URL=postgresql://postgres:pw@localhost:5432/chaching_test
 * Without it, DB tests are skipped (pure tests still run).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim() || "";
export const hasTestDb = TEST_DATABASE_URL.length > 0;

function withSchema(url: string, schema: string): string {
  const u = new URL(url);
  u.searchParams.set("schema", schema);
  return u.toString();
}

export async function createTestDb(prefix: string) {
  const schema = `t_${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const admin = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  await admin.$disconnect();
  const db = new PrismaClient({ datasourceUrl: withSchema(TEST_DATABASE_URL, schema) });
  const dir = path.resolve("prisma/migrations");
  for (const name of readdirSync(dir).sort()) {
    let sql: string;
    try {
      sql = readFileSync(path.join(dir, name, "migration.sql"), "utf8");
    } catch {
      continue;
    }
    const stmts = sql
      .split(/;\s*\n/)
      .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
      .filter((s) => s && !/^CREATE SCHEMA/i.test(s));
    for (const stmt of stmts) await db.$executeRawUnsafe(stmt);
  }
  return {
    db,
    async drop() {
      await db.$disconnect();
      const a = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
      await a.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await a.$disconnect();
    },
  };
}
