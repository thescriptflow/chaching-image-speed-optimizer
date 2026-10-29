import db from "../db.server";
import { collectAudit } from "../lib/audit";
import { describeError } from "../lib/errors";
import { parsePsi, psiRequestUrl } from "../lib/pagespeed";
import { unauthenticated } from "../shopify.server";
import { gql, type AdminClient } from "./shopify/graphql";
import { iterateProductImages } from "./shopify/products.server";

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

export async function runPsi(pageUrl: string, fetchImpl: typeof fetch = fetch, apiKey = process.env.PAGESPEED_API_KEY) {
  const res = await fetchImpl(psiRequestUrl(pageUrl, apiKey), { signal: AbortSignal.timeout(120_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (body as { error?: { message?: string } } | null)?.error?.message;
    throw new Error(
      res.status === 429
        ? "Google PageSpeed rate limit reached. Try again in a few minutes (or set PAGESPEED_API_KEY)."
        : `PageSpeed Insights error (HTTP ${res.status})${msg ? `: ${msg}` : ""}`,
    );
  }
  return parsePsi(body);
}

export async function startSpeedTests(shop: string, admin: AdminClient) {
  const running = await db.speedTest.findFirst({
    where: { shop, status: "running", createdAt: { gt: new Date(Date.now() - 5 * 60 * 1000) } },
  });
  if (running) return;
  const urls = await getStorefrontUrls(admin);
  const targets: Array<{ pageType: string; url: string }> = [{ pageType: "home", url: urls.home }];
  if (urls.product) targets.push({ pageType: "product", url: urls.product });
  const rows = await Promise.all(targets.map((t) => db.speedTest.create({ data: { shop, ...t } })));
  for (const row of rows) {
    void (async () => {
      try {
        const r = await runPsi(row.url);
        await db.speedTest.update({ where: { id: row.id }, data: { ...r, status: "completed", finishedAt: new Date() } });
        console.log(`[speed-report] ${shop} ${row.pageType} score=${r.score} password=${r.passwordProtected}`);
      } catch (err) {
        console.error(`[speed-report] ${shop} ${row.pageType} speed test failed`, err);
        await db.speedTest
          .update({ where: { id: row.id }, data: { status: "failed", error: describeError(err), finishedAt: new Date() } })
          .catch(() => undefined);
      }
    })();
  }
}

/** Data for the Speed report page and the dashboard card. */
export async function getSpeedReport(shop: string) {
  const [audit, tests, optimized] = await Promise.all([
    db.auditRun.findFirst({ where: { shop }, orderBy: { createdAt: "desc" } }),
    db.speedTest.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 40 }),
    db.imageRecord.aggregate({
      where: { shop, status: "optimized" },
      _sum: { originalBytes: true, optimizedBytes: true },
      _count: { _all: true },
    }),
  ]);
  const completedHome = tests.filter((t) => t.pageType === "home" && t.status === "completed" && t.score != null);
  return {
    audit,
    tests,
    latestHome: completedHome[0] ?? null,
    firstHome: completedHome.at(-1) ?? null,
    weight: {
      optimizedImages: optimized._count._all,
      before: optimized._sum.originalBytes ?? 0,
      after: optimized._sum.optimizedBytes ?? 0,
    },
  };
}
