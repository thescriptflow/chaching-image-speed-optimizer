import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readDotenvValue } from "../lib/pagespeed";

const cache = new Map<string, string | undefined>();

/** A secret from the environment, or (outside production) from .env in the project folder. */
export function envValue(name: string): string | undefined {
  const v = process.env[name]?.trim();
  if (v) return v;
  if (process.env.NODE_ENV === "production") return undefined;
  if (!cache.has(name)) {
    try {
      cache.set(name, readDotenvValue(readFileSync(join(process.cwd(), ".env"), "utf8"), name));
    } catch {
      cache.set(name, undefined);
    }
  }
  return cache.get(name);
}
