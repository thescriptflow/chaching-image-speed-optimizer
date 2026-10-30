import db from "../db.server";
import { auditImage, AUDIT_ROW_CAP, collectAudit, filenameOf, summarize, type AuditRow, type AuditSummary } from "../lib/audit";
import { planFix, type FixImageInput } from "../lib/audit-fix";
import { IMAGE_STATUS, JOB_STATUS, JOB_TYPE } from "../lib/constants";
import { startOptimizeJob } from "./jobs.server";
import { GraphqlMediaGateway } from "./shopify/media-gateway.server";
import { describeError } from "../lib/errors";
import { envValue } from "./env-key.server";
import { AUTO_RESCAN_HOURS, computeHealthScore, isStale, shouldSnapshot } from "../lib/health";
import { parsePsi, pickPsiKey, PsiRateLimitError, psiRequestUrl, withPsiRetry } from "../lib/pagespeed";
import { getSettings } from "./store.server";
import { unauthenticated } from "../shopify.server";
import { gql, type AdminClient } from "./shopify/graphql";
import { getProductImages, iterateProductImages, type ProductImage } from "./shopify/products.server";

// ---------------------------------------------------------------------------
// Image audit
// ---------------------------------------------------------------------------

export async function startAudit(shop: string) {
  const running = await db.auditRun.findFirst({
    where: { shop, status: "running", createdAt: { gt: new Date(Date.now() - 15 * 60 * 1000) } },
  });
  if (running) return running;
  const run = await db.auditRun.create({ data: { shop } });
  void (async () => {
    try {
      const { admin } = await unauthenticated.admin(shop);
      const res = await collectAudit(iterateProductImages(admin, { first: 50 }));
      await db.auditRun.update({
        where: { id: run.id },
        data: {
          status: "completed",
          productCount: res.productCount,
          imageCount: res.imageCount,
          totalBytes: res.totalBytes,
          summary: JSON.stringify(res.summary),
          rows: JSON.stringify(res.rows),
          finishedAt: new Date(),
        },
      });
      await recordScoreSnapshot(shop).catch((err) => console.error("[speed-report] snapshot", err));
      console.log(`[speed-report] ${shop} audit done: ${res.imageCount} images, ${res.summary.flagged} flagged`);
    } catch (err) {
      console.error(`[speed-report] ${shop} audit failed`, err);
      await db.auditRun
        .update({ where: { id: run.id }, data: { status: "failed", error: describeError(err), finishedAt: new Date() } })
        .catch(() => undefined);
    }
  })();
  return run;
}

// ---------------------------------------------------------------------------
// PageSpeed Insights
// ---------------------------------------------------------------------------

export async function getStorefrontUrls(admin: AdminClient): Promise<{ home: string; product: string | null }> {
  const data = await gql<{
    shop: { primaryDomain: { url: string } };
    products: { nodes: Array<{ handle: string }> };
  }>(
    admin,
    `query StoreUrls { shop { primaryDomain { url } } products(first: 1, query: "status:active", sortKey: UPDATED_AT, reverse: true) { nodes { handle } } }`,
  );
  const home = data.shop.primaryDomain.url.replace(/\/$/, "");
  const handle = data.products.nodes[0]?.handle;
  return { home, product: handle ? `${home}/products/${handle}` : null };
}

/** PAGESPEED_API_KEY from the environment, or from .env in the project folder (dev). */
export function envPsiKey(): string | undefined {
  return envValue("PAGESPEED_API_KEY");
}

export async function resolvePsiKey(shop: string) {
  const s = await getSettings(shop);
  return pickPsiKey(s.pagespeedApiKey, envPsiKey());
}

export async function runPsi(pageUrl: string, apiKey?: string, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(psiRequestUrl(pageUrl, apiKey), { signal: AbortSignal.timeout(120_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (body as { error?: { message?: string } } | null)?.error?.message;
    if (res.status === 429) throw new PsiRateLimitError();
    if (res.status === 400 && /api key/i.test(msg ?? "")) throw new Error("Your PageSpeed API key is not valid. Check it in Settings.");
    if (res.status === 403) throw new Error(`Google refused the PageSpeed API key (HTTP 403)${msg ? `: ${msg}` : ""}. Make sure the PageSpeed Insights API is enabled for it.`);
    throw new Error(`PageSpeed Insights error (HTTP ${res.status})${msg ? `: ${msg}` : ""}`);
  }
  return parsePsi(body);
}

export async function startSpeedTests(shop: string, admin: AdminClient) {
  const running = await db.speedTest.findFirst({
    where: { shop, status: "running", createdAt: { gt: new Date(Date.now() - 5 * 60 * 1000) } },
  });
  if (running) return;
  const urls = await getStorefrontUrls(admin);
  const { key, source } = await resolvePsiKey(shop);
  const targets: Array<{ pageType: string; url: string }> = [{ pageType: "home", url: urls.home }];
  if (urls.product) targets.push({ pageType: "product", url: urls.product });
  const rows = [];
  for (const t of targets) rows.push(await db.speedTest.create({ data: { shop, ...t } }));
  console.log(`[speed-report] ${shop} speed test started (key: ${source})`);
  // Serially: one page at a time, retrying 429s with backoff.
  void (async () => {
    let limited = false;
    for (const row of rows) {
      if (limited) {
        await db.speedTest.delete({ where: { id: row.id } }).catch(() => undefined);
        continue;
      }
      try {
        const r = await withPsiRetry(() => runPsi(row.url, key));
        await db.speedTest.update({ where: { id: row.id }, data: { ...r, status: "completed", finishedAt: new Date() } });
        await recordScoreSnapshot(shop).catch(() => undefined);
        await db.shopSettings.update({ where: { shop }, data: { pagespeedLimitedAt: null } }).catch(() => undefined);
        console.log(`[speed-report] ${shop} ${row.pageType} score=${r.score} password=${r.passwordProtected}`);
      } catch (err) {
        if (err instanceof PsiRateLimitError) {
          // Don't clutter history with rate-limit rows; remember it for the banner instead.
          limited = true;
          console.warn(`[speed-report] ${shop} ${row.pageType} rate limited by Google (key: ${source})`);
          await db.speedTest.delete({ where: { id: row.id } }).catch(() => undefined);
          await db.shopSettings.update({ where: { shop }, data: { pagespeedLimitedAt: new Date() } }).catch(() => undefined);
          continue;
        }
        console.error(`[speed-report] ${shop} ${row.pageType} speed test failed`, err);
        await db.speedTest
          .update({ where: { id: row.id }, data: { status: "failed", error: describeError(err), finishedAt: new Date() } })
          .catch(() => undefined);
      }
    }
  })();
}

/** Data for the Speed report page and the dashboard card. */
export async function getSpeedReport(shop: string) {
  await db.speedTest.deleteMany({ where: { shop, status: "failed", error: { contains: "rate limit" } } });
  const [audit, tests, optimized, settings] = await Promise.all([
    db.auditRun.findFirst({ where: { shop }, orderBy: { createdAt: "desc" } }),
    db.speedTest.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 40 }),
    db.imageRecord.aggregate({
      where: { shop, status: "optimized" },
      _sum: { originalBytes: true, optimizedBytes: true },
      _count: { _all: true },
    }),
    getSettings(shop),
  ]);
  const lastOk = tests.find((t) => t.status === "completed");
  const limitedAt = settings.pagespeedLimitedAt;
  const rateLimited = !!limitedAt && Date.now() - limitedAt.getTime() < 24 * 3600_000 && (!lastOk || lastOk.createdAt < limitedAt);
  const completedHome = tests.filter((t) => t.pageType === "home" && t.status === "completed" && t.score != null);
  return {
    audit,
    tests,
    rateLimited,
    keySource: pickPsiKey(settings.pagespeedApiKey, envPsiKey()).source,
    latestHome: completedHome[0] ?? null,
    firstHome: completedHome.at(-1) ?? null,
    weight: {
      optimizedImages: optimized._count._all,
      before: optimized._sum.originalBytes ?? 0,
      after: optimized._sum.optimizedBytes ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Fix from the report: free alt/filename updates + credit-based conversion
// ---------------------------------------------------------------------------

export interface FixOutcome {
  productId: string;
  title: string;
  tone: "success" | "info" | "warning" | "critical";
  message: string;
}

function toFixInputs(images: ProductImage[]): FixImageInput[] {
  const counters = new Map<string, number>();
  return images.map((i) => {
    const n = (counters.get(i.productId) ?? 0) + 1;
    counters.set(i.productId, n);
    return { ...i, index: n };
  });
}

/** Re-check the given products and replace their rows in the latest completed audit. */
export async function reauditProducts(shop: string, admin: AdminClient, productIds: string[]) {
  const run = await db.auditRun.findFirst({ where: { shop, status: "completed" }, orderBy: { createdAt: "desc" } });
  if (!run || productIds.length === 0) return;
  const images = await getProductImages(admin, productIds);
  const ids = new Set(productIds);
  const keep = (JSON.parse(run.rows || "[]") as AuditRow[]).filter((r) => !ids.has(r.productId));
  const fresh = images.map(auditImage).filter((r) => r.issues.length);
  const rows = [...keep, ...fresh].slice(0, AUDIT_ROW_CAP);
  await db.auditRun.update({
    where: { id: run.id },
    data: { rows: JSON.stringify(rows), summary: JSON.stringify(summarize(rows, run.imageCount)), finishedAt: new Date() },
  });
  await recordScoreSnapshot(shop).catch((err) => console.error("[speed-report] snapshot", err));
}

/** Products whose optimize jobs finished after the audit: re-audit them so fixed rows disappear. */
export async function refreshAuditAfterJobs(shop: string, admin: AdminClient) {
  const run = await db.auditRun.findFirst({ where: { shop, status: "completed" }, orderBy: { createdAt: "desc" } });
  if (!run?.finishedAt) return;
  const jobs = await db.job.findMany({
    where: { shop, type: JOB_TYPE.OPTIMIZE, finishedAt: { gt: run.finishedAt }, status: { notIn: [JOB_STATUS.QUEUED, JOB_STATUS.RUNNING] } },
    select: { params: true },
  });
  if (jobs.length === 0) return;
  const ids = new Set<string>();
  for (const j of jobs) {
    try {
      for (const id of (JSON.parse(j.params) as { productIds?: string[] }).productIds ?? []) ids.add(id);
    } catch {
      /* ignore */
    }
  }
  await reauditProducts(shop, admin, [...ids].slice(0, 250));
}

/**
 * Fix flagged products: alt text / filename are updated for free right away for images that
 * don't need conversion; images that need WebP conversion go to a normal optimize job (credits).
 */
export async function fixFromReport(args: { shop: string; admin: AdminClient; productIds: string[]; credits: number }) {
  const { shop, admin, productIds } = args;
  const settings = await getSettings(shop);
  const images = await getProductImages(admin, productIds);
  const plan = planFix(toFixInputs(images), settings, { alsoForConverted: true });
  const gateway = new GraphqlMediaGateway(admin);
  const outcomes = new Map<string, { title: string; meta: number; metaErr: string[]; renamed: string[]; convert: number; note?: string }>();
  for (const id of productIds) outcomes.set(id, { title: images.find((i) => i.productId === id)?.productTitle ?? id, meta: 0, metaErr: [], renamed: [], convert: 0 });

  let altOk = 0;
  let renameOk = 0;
  for (const change of plan.metadata) {
    const o = outcomes.get(change.productId)!;
    const from = images.find((i) => i.mediaId === change.mediaId);
    const fromName = from ? filenameOf(from.url) : "image";
    try {
      await gateway.updateMetadata(change.mediaId, { alt: change.alt, filename: change.filename });
      o.meta++;
      if (change.alt) altOk++;
      if (change.filename) {
        renameOk++;
        o.renamed.push(`${fromName} → ${change.filename}`);
      }
    } catch (err) {
      if (change.filename) {
        // Rename refused: report it per image, but still apply the alt text if any.
        o.metaErr.push(`rename ${fromName} → ${change.filename} failed: ${describeError(err)}`);
        if (change.alt) {
          try {
            await gateway.updateMetadata(change.mediaId, { alt: change.alt });
            o.meta++;
            altOk++;
          } catch (err2) {
            o.metaErr.push(`alt text for ${fromName}: ${describeError(err2)}`);
          }
        }
      } else o.metaErr.push(`alt text for ${fromName}: ${describeError(err)}`);
    }
  }

  // Which images actually can be converted (DB status) and why not otherwise.
  const records = await db.imageRecord.findMany({
    where: { shop, mediaId: { in: plan.convert.map((c) => c.mediaId) } },
    select: { mediaId: true, status: true, skipReason: true },
  });
  const byMedia = new Map(records.map((r) => [r.mediaId, r]));
  const convertProducts = new Set<string>();
  for (const c of plan.convert) {
    const rec = byMedia.get(c.mediaId);
    const o = outcomes.get(c.productId)!;
    if (rec?.status === IMAGE_STATUS.OPTIMIZING) o.note = "An image is being optimized right now.";
    else if (rec?.status === IMAGE_STATUS.OPTIMIZED) o.note = "Already optimized by the app (Shopify still reports the old size; rescan later).";
    else if (rec?.status === IMAGE_STATUS.SKIPPED && rec.skipReason && !/credit/i.test(rec.skipReason))
      o.note = `Conversion skipped earlier: ${rec.skipReason}.`;
    else {
      o.convert++;
      convertProducts.add(c.productId);
    }
  }

  let jobMessage = "";
  if (convertProducts.size > 0) {
    if (args.credits < 1) jobMessage = "No credits left for WebP conversion.";
    else {
      try {
        await startOptimizeJob({ shop, admin, productIds: [...convertProducts], testMode: false });
      } catch (err) {
        jobMessage = describeError(err);
      }
    }
  }

  await recordProgress(shop, { alt: altOk, renamed: renameOk, fixed: true }).catch((err) => console.error("[speed-report] progress", err));
  await reauditProducts(shop, admin, productIds).catch((err) => console.error("[speed-report] re-audit failed", err));

  const result: FixOutcome[] = [];
  for (const [productId, o] of outcomes) {
    const parts: string[] = [];
    let tone: FixOutcome["tone"] = "success";
    if (o.meta) parts.push(`Alt text / filename fixed on ${o.meta} image(s) (free).`);
    if (o.renamed.length) parts.push(`Renamed: ${o.renamed.join(", ")}.`);
    if (o.metaErr.length) {
      parts.push(`Problems: ${o.metaErr.join("; ")}`);
      tone = "critical";
    }
    if (o.convert) {
      if (jobMessage) {
        parts.push(`WebP conversion not started: ${jobMessage}`);
        tone = tone === "critical" ? tone : "warning";
      } else parts.push(`${o.convert} image(s) queued for WebP conversion (1 credit each).`);
    }
    if (o.note) {
      parts.push(o.note);
      if (tone === "success" && !o.meta && !o.convert) tone = "info";
    }
    if (parts.length === 0) {
      parts.push("Nothing to fix: no missing alt text or messy filenames, and no images needing conversion.");
      tone = "info";
    }
    console.log(`[speed-report] ${shop} fix ${productId}: ${parts.join(" ")}`);
    result.push({ productId, title: o.title, tone, message: parts.join(" ") });
  }
  return result;
}

/** Dashboard counters + onboarding "Fix" step. Safe to call often. */
export async function recordProgress(shop: string, p: { alt?: number; renamed?: number; fixed?: boolean }) {
  const data: Record<string, unknown> = {};
  if (p.alt) data.altWrittenCount = { increment: p.alt };
  if (p.renamed) data.renamedCount = { increment: p.renamed };
  if (Object.keys(data).length) await db.shopSettings.updateMany({ where: { shop }, data });
  if (p.fixed) await db.shopSettings.updateMany({ where: { shop, onboardingFixedAt: null }, data: { onboardingFixedAt: new Date() } });
}

/** Onboarding "See problems" step: the merchant opened a completed report. */
export async function markReportSeen(shop: string) {
  await db.shopSettings.updateMany({ where: { shop, onboardingSeenAt: null }, data: { onboardingSeenAt: new Date() } });
}

/** Current health score from the latest completed audit + latest homepage PageSpeed score. */
export async function currentHealth(shop: string) {
  const [audit, home] = await Promise.all([
    db.auditRun.findFirst({ where: { shop, status: "completed" }, orderBy: { createdAt: "desc" } }),
    db.speedTest.findFirst({ where: { shop, pageType: "home", status: "completed", score: { not: null }, passwordProtected: false }, orderBy: { createdAt: "desc" } }),
  ]);
  const summary = audit ? (JSON.parse(audit.summary) as AuditSummary) : null;
  return { audit, summary, health: computeHealthScore(summary, home?.score ?? null) };
}

/** Store a score history point when the score changed (or every few hours). */
export async function recordScoreSnapshot(shop: string, now = new Date()) {
  const { summary, health } = await currentHealth(shop);
  if (!health) return null;
  const last = await db.scoreSnapshot.findFirst({ where: { shop }, orderBy: { createdAt: "desc" } });
  if (!shouldSnapshot(last, health.score, now)) return last;
  return db.scoreSnapshot.create({
    data: { shop, score: health.score, imageScore: health.imageScore, psiScore: health.psiScore, flagged: summary?.flagged ?? 0, images: summary?.images ?? 0, createdAt: now },
  });
}

/**
 * Keep the dashboard data fresh without a manual rescan: re-audit products touched by finished
 * jobs, and start a background full scan when the last one is older than AUTO_RESCAN_HOURS.
 */
export async function autoRefresh(shop: string, admin: AdminClient) {
  await refreshAuditAfterJobs(shop, admin).catch((err) => console.error("[speed-report] refresh after jobs failed", err));
  const last = await db.auditRun.findFirst({ where: { shop }, orderBy: { createdAt: "desc" } });
  if (last && last.status !== "running" && isStale(last.finishedAt ?? last.createdAt)) {
    console.log(`[speed-report] ${shop} last scan is older than ${AUTO_RESCAN_HOURS} h; rescanning in the background`);
    await startAudit(shop);
    return true;
  }
  return false;
}
