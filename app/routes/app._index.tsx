// app/routes/app._index.tsx
import { THEME } from "../lib/theme";
import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useActionData, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { BrandStyles, Celebration, HealthRing, Skeleton, Sparkline, StatCard } from "../components/Brand";
import db from "../db.server";
import type { AuditRow, AuditSummary } from "../lib/audit";
import { computeHealthScore, HEALTH_WEIGHTS, onboardingProgress, timeAgo } from "../lib/health";
import { resolveAiProvider } from "../services/ai-alt.server";
import { autoRefresh, fixFromReport, recordScoreSnapshot, refreshAuditAfterJobs, startAudit } from "../services/speed-report.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { formatBytes, percentSaved } from "../lib/format";
import { authenticate } from "../shopify.server";
import { getCreditBalance, getDashboardStats, getSettings } from "../services/store.server";
import { getSpeedReport } from "../services/speed-report.server";
import { estimateSecondsSaved } from "../lib/audit";

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);

  const [settings, activePurchase] = await Promise.all([
    getSettings(shop),
    db.purchase.findFirst({
      where: { shop, status: "ACTIVE" },
      select: { id: true },
    }),
  ]);

  // Redirect immediately to /app/onboarding before running heavy dashboard/audit queries
  const hasCompletedOnboarding = Boolean(
    (settings as any)?.hasCompletedOnboarding ||
      settings.onboardingSeenAt ||
      activePurchase
  );

  if (!hasCompletedOnboarding) {
    throw redirect(`/app/onboarding${url.search}`);
  }

  // Cap autoRefresh to 2.5s so slow external scans never block dashboard rendering
  const autoRescan = await withTimeout(
    autoRefresh(shop, admin).catch((err) => {
      console.error("[dashboard] auto refresh failed", err);
      return false;
    }),
    2500,
    false
  );

  await recordScoreSnapshot(shop).catch(() => undefined);

  const [stats, report, ai, perProductRaw, snapshots] = await Promise.all([
    getDashboardStats(shop),
    getSpeedReport(shop),
    resolveAiProvider(shop),
    db.imageRecord.groupBy({
      by: ["productId", "productTitle"],
      where: { shop, status: "optimized" },
      _sum: { originalBytes: true, optimizedBytes: true },
      _count: { _all: true },
    }),
    db.scoreSnapshot.findMany({
      where: { shop },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: { score: true, createdAt: true },
    }),
  ]);

  const completed = report.audit?.status === "completed" ? report.audit : null;
  const summary = completed ? (JSON.parse(completed.summary) as AuditSummary) : null;
  const psi = report.latestHome && !report.latestHome.passwordProtected ? report.latestHome.score : null;
  const health = computeHealthScore(summary, psi);
  const flaggedProducts = completed
    ? [...new Set((JSON.parse(completed.rows || "[]") as AuditRow[]).map((r) => r.productId))].length
    : 0;
  const onboarding = onboardingProgress({
    scanned: !!completed,
    seen: !!settings.onboardingSeenAt,
    fixed: !!settings.onboardingFixedAt,
  });

  // Celebrate once: the first dashboard visit after all steps are done.
  const celebrate = onboarding.complete && !settings.onboardingCelebratedAt;
  if (celebrate) {
    await db.shopSettings.update({ where: { shop }, data: { onboardingCelebratedAt: new Date() } });
  }

  const perProduct = perProductRaw
    .map((p) => ({
      productId: p.productId,
      title: p.productTitle || "Product",
      images: p._count._all,
      before: p._sum.originalBytes ?? 0,
      after: p._sum.optimizedBytes ?? 0,
    }))
    .filter((p) => p.before > p.after)
    .sort((a, b) => b.before - b.after - (a.before - a.after))
    .slice(0, 8);

  const history = snapshots.reverse();
  const auditRunning = report.audit?.status === "running";

  return {
    ...stats,
    health,
    history: history.map((h) => h.score),
    firstScore: history[0]?.score ?? null,
    firstScoreAt: history[0]?.createdAt.toISOString() ?? null,
    updatedAt: (completed?.finishedAt ?? completed?.createdAt)?.toISOString() ?? null,
    auditRunning,
    autoRescan,
    summary,
    flaggedProducts,
    convertCandidates: summary ? Math.max(summary.oversized, summary["not-webp"]) : 0,
    onboarding,
    showOnboarding: !onboarding.complete || celebrate,
    celebrate,
    results: {
      altWritten: settings.altWrittenCount,
      renamed: settings.renamedCount,
      firstScore: report.firstHome?.score ?? null,
      latestScore: report.latestHome?.score ?? null,
    },
    perProduct,
    features: {
      autoOptimize: settings.autoOptimize,
      aiProvider: ai.provider,
    },
    speed: {
      hasAudit: !!report.audit,
      flagged: report.audit?.status === "completed" ? (JSON.parse(report.audit.summary).flagged as number) : null,
      score: report.latestHome?.score ?? null,
      passwordProtected: report.latestHome?.passwordProtected ?? false,
      saved: Math.max(0, report.weight.before - report.weight.after),
    },
    activeJob: stats.activeJob
      ? {
          id: stats.activeJob.id,
          type: stats.activeJob.type,
          total: stats.activeJob.total,
          processed: stats.activeJob.processed,
        }
      : null,
    recentJobs: stats.recentJobs.map((j) => ({
      id: j.id,
      type: j.type,
      status: j.status,
      testMode: j.testMode,
      total: j.total,
      succeeded: j.succeeded,
      skipped: j.skipped,
      failed: j.failed,
      error: j.error,
      createdAt: j.createdAt.toISOString(),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  if (form.get("intent") === "refresh") {
    await refreshAuditAfterJobs(shop, admin).catch(() => undefined);
    await startAudit(shop);
    return { ok: true, message: "Rescanning your store in the background. The score updates by itself in about a minute." };
  }
  if (form.get("intent") !== "fixEverything") return { ok: false, message: "Unknown action." };
  const audit = await db.auditRun.findFirst({ where: { shop, status: "completed" }, orderBy: { createdAt: "desc" } });
  if (!audit) return { ok: false, message: "Scan your store first, then fix everything in one click." };
  const ids = [...new Set((JSON.parse(audit.rows || "[]") as AuditRow[]).map((r) => r.productId))];
  if (ids.length === 0) return { ok: true, message: "Nothing to fix. Your images look great! ✨" };
  const batch = ids.slice(0, FIX_BATCH);
  const outcomes = await fixFromReport({ shop, admin, productIds: batch, credits: await getCreditBalance(shop) });
  const bad = outcomes.filter((o) => o.tone === "critical" || o.tone === "warning");
  const more = ids.length - batch.length;
  return {
    ok: bad.length === 0,
    message:
      `Fixed ${outcomes.length - bad.length} of ${outcomes.length} product(s). Alt text and filenames are done now; WebP conversions run in the background.` +
      (more > 0 ? ` Click again for the remaining ${more}.` : "") +
      (bad.length ? ` Needs attention: ${bad.slice(0, 3).map((o) => `${o.title}: ${o.message}`).join(" | ")}` : ""),
  };
};

const FIX_BATCH = 250;

const ISSUE_TEXT: Record<keyof typeof HEALTH_WEIGHTS, string> = {
  oversized: "oversized images",
  "not-webp": "images not in WebP",
  "missing-alt": "images missing alt text",
  "messy-filename": "messy filenames",
  "weak-alt": "weak alt texts",
};

function toneFor(status: string) {
  if (status === "completed") return "success";
  if (status === "failed") return "critical";
  return "info";
}

function FeatureCard({ icon, title, status, tone, text, href, cta }: { icon: string; title: string; status: string; tone: "success" | "info" | "warning" | "neutral"; text: string; href: string; cta: string }) {
  return (
    <div style={{ background: THEME.surface, border: `1px solid ${THEME.line}`, borderRadius: 12, padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontWeight: 700, color: THEME.ink }}>
          <span aria-hidden="true">{icon} </span>
          {title}
        </span>
        <s-badge tone={tone}>{status}</s-badge>
      </div>
      <div style={{ color: THEME.muted, fontSize: 13, flex: 1 }}>{text}</div>
      <div>
        <s-button href={href}>{cta}</s-button>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const nav = useNavigation();
  const revalidator = useRevalidator();
  const fixing = nav.state === "submitting" && nav.formData?.get("intent") === "fixEverything";
  const refreshing = (nav.state === "submitting" && nav.formData?.get("intent") === "refresh") || data.auditRunning;
  const loading = nav.state === "loading" && nav.location?.pathname === "/app";

  // Poll while a job is running so progress updates live.
  const active = !!data.activeJob || data.auditRunning;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => revalidator.revalidate(), 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const savedPct = percentSaved(data.originalBytes, data.originalBytes - data.bytesSaved);
  const scoreDelta = data.results.firstScore != null && data.results.latestScore != null ? data.results.latestScore - data.results.firstScore : null;
  const h = data.health;
  const needCredits = data.convertCandidates > data.credits;

  return (
    <s-page heading="Dashboard">
      <s-button slot="primary-action" href="/app/speed">
        Speed report
      </s-button>
      <s-button slot="secondary-actions" href="/app/optimize">
        Optimize images
      </s-button>
      <BrandStyles />

      <BrandHeader subtitle="Lighter images, faster pages, better image SEO. Every KB saved is money in the bank. 💰" />

      {result && (
        <s-banner tone={result.ok ? "success" : "warning"} heading={result.ok ? "Done!" : "Partly done"}>
          <s-paragraph>{result.message}</s-paragraph>
        </s-banner>
      )}

      {data.celebrate && (
        <Celebration>You scanned, reviewed and fixed your store. Keep the score green by rescanning after you add products.</Celebration>
      )}

      {data.activeJob && (
        <s-banner tone="info" heading="Optimization in progress">
          <s-paragraph>
            {data.activeJob.type === "restore" ? "Restoring" : data.activeJob.type === "auto_optimize" ? "Auto-optimizing" : "Optimizing"}{" "}
            {data.activeJob.processed} of {data.activeJob.total} images. You can leave this page; the job keeps running.
          </s-paragraph>
        </s-banner>
      )}

      {data.credits < 1 && (
        <s-banner tone="warning" heading="You're out of credits">
          <s-paragraph>WebP conversion is paused until you add credits. Alt text and filename fixes stay free. Free credits top up to 100 each month.</s-paragraph>
          <s-button slot="secondary-actions" href="/app/plans">See plans</s-button>
        </s-banner>
      )}

      {/* ---------------- Store health ---------------- */}
      <s-section heading="Store health">
        {loading ? (
          <div className="cc-hero">
            <Skeleton height={148} width={148} radius={74} />
            <div style={{ flex: 1, minWidth: 220, display: "grid", gap: 10 }}>
              <Skeleton height={20} width="60%" />
              <Skeleton height={14} />
              <Skeleton height={14} width="80%" />
            </div>
          </div>
        ) : h ? (
          <div className="cc-hero">
            <div style={{ display: "grid", justifyItems: "center", gap: 6 }}>
              <HealthRing score={h.score} tone={h.tone} label={h.label} />
              <s-badge tone={h.tone}>{h.label}</s-badge>
            </div>
            <div style={{ flex: 1, minWidth: 240, display: "grid", gap: 8 }}>
              <s-heading>
                {h.score >= 90 ? "Looking sharp! 🚀" : h.score >= 80 ? "Nice, just a few things left 👍" : h.score >= 50 ? "Room to grow 💡" : "Let's speed things up ⚡"}
              </s-heading>
              {h.penalties.length === 0 ? (
                <s-paragraph>No image problems found in the last scan.</s-paragraph>
              ) : (
                <s-unordered-list>
                  {h.penalties.slice(0, 4).map((p) => (
                    <s-list-item key={p.issue}>
                      {p.count} {ISSUE_TEXT[p.issue]} (−{p.points} pts)
                    </s-list-item>
                  ))}
                </s-unordered-list>
              )}
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                {data.history.length > 1 && <Sparkline scores={data.history} />}
                {data.firstScore != null && data.history.length > 1 && (
                  <s-text>
                    Score: {data.firstScore} → {h.score} since {new Date(data.firstScoreAt!).toLocaleDateString()}
                  </s-text>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <s-text color="subdued">
                  {data.auditRunning ? "Updating now…" : `Last updated ${timeAgo(data.updatedAt)}`}
                </s-text>
                <Form method="post">
                  <input type="hidden" name="intent" value="refresh" />
                  <s-button type="submit" variant="tertiary" {...(refreshing ? { loading: true } : {})}>↻ Refresh</s-button>
                </Form>
              </div>
              <s-text color="subdued">
                Score = image checks{h.psiScore != null ? ` (70%) + mobile PageSpeed ${h.psiScore} (30%)` : ""}. Updates by itself after fixes, conversions and product edits, and rescans daily.
              </s-text>
              {data.flaggedProducts > 0 && (
                <Form method="post">
                  <input type="hidden" name="intent" value="fixEverything" />
                  <s-stack direction="block" gap="small-200">
                    <div>
                      <s-button type="submit" variant="primary" {...(fixing ? { loading: true } : {})}>
                        ✨ Fix everything ({data.flaggedProducts} product{data.flaggedProducts === 1 ? "" : "s"})
                      </s-button>
                    </div>
                    <s-text color="subdued">
                      Alt text and filenames are free. WebP conversion uses 1 credit per image (up to about {data.convertCandidates}); you have {data.credits}.
                      {needCredits ? " Some conversions will wait until you add credits." : ""} Originals are backed up first.
                    </s-text>
                  </s-stack>
                </Form>
              )}
            </div>
          </div>
        ) : (
          <div className="cc-hero">
            <HealthRing score={0} tone="warning" label="Not scanned" />
            <div style={{ flex: 1, minWidth: 240, display: "grid", gap: 8 }}>
              <s-heading>What's your store's score? 🤔</s-heading>
              <s-paragraph>
                A free scan checks every product image for size, format, alt text and filenames, and gives you a health score from 0 to 100. It takes about a minute.
              </s-paragraph>
              <div>
                <s-button href="/app/speed" variant="primary">Scan my store</s-button>
              </div>
            </div>
          </div>
        )}
      </s-section>

      {/* ---------------- Onboarding ---------------- */}
      {data.showOnboarding && !data.celebrate && (
        <s-section heading={`Get started: ${data.onboarding.done} of ${data.onboarding.total} done`}>
          <div role="progressbar" aria-valuemin={0} aria-valuemax={data.onboarding.total} aria-valuenow={data.onboarding.done} aria-label="Setup progress"
            style={{ height: 8, background: THEME.line, borderRadius: 8, overflow: "hidden", marginBottom: 12 }}>
            <div style={{ height: "100%", width: `${(data.onboarding.done / data.onboarding.total) * 100}%`, background: THEME.ink, transition: "width 400ms" }} />
          </div>
          <s-stack direction="block" gap="small-200">
            {data.onboarding.steps.map((st, i) => {
              const current = !st.done && data.onboarding.steps.slice(0, i).every((x) => x.done);
              return (
                <div key={st.key} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  <span aria-hidden="true" style={{ width: 28, height: 28, borderRadius: "50%", display: "grid", placeItems: "center", fontWeight: 800,
                    background: st.done ? THEME.ink : current ? THEME.muted : THEME.line, color: st.done ? THEME.surface : THEME.ink }}>
                    {st.done ? "✓" : i + 1}
                  </span>
                  <span style={{ flex: 1, textDecoration: st.done ? "line-through" : "none", color: st.done ? THEME.subtle : THEME.ink }}>
                    {st.label}
                    <span className="sr-only">{st.done ? " (done)" : ""}</span>
                  </span>
                  {current && <s-button href={st.href} variant="primary">{st.cta}</s-button>}
                </div>
              );
            })}
          </s-stack>
        </s-section>
      )}

      {/* ---------------- Results ---------------- */}
      <s-section heading="Your results">
        {loading ? (
          <div className="cc-grid">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} height={96} radius={12} />)}</div>
        ) : (
          <div className="cc-grid">
            <StatCard icon="💾" label="Saved" value={formatBytes(data.bytesSaved)} hint={savedPct > 0 ? `${savedPct}% smaller · ~${estimateSecondsSaved(data.bytesSaved)} s on 4G` : "Optimize images to start saving"} />
            <StatCard icon="🖼️" label="Images optimized" value={data.lifetimeOptimized} hint={`${data.optimized} currently optimized`} accent={THEME.muted} />
            <StatCard icon="✍️" label="Alt texts written" value={data.results.altWritten} hint="By Fix and AI alt text" accent={THEME.muted} />
            <StatCard icon="🏷️" label="Files renamed" value={data.results.renamed} hint="Messy names → SEO names" accent={THEME.subtle} />
            <StatCard
              icon="⚡"
              label="Mobile speed score"
              value={data.results.latestScore ?? "–"}
              hint={scoreDelta == null ? "Run a speed test in the Speed report" : scoreDelta === 0 ? `Same as first test (${data.results.firstScore})` : `${scoreDelta > 0 ? "▲ +" : "▼ "}${scoreDelta} since first test (${data.results.firstScore})`}
              accent={scoreDelta != null && scoreDelta < 0 ? THEME.graphicLight : THEME.ink}
            />
            <StatCard icon="🪙" label="Credits left" value={data.credits} hint="1 credit = 1 WebP conversion" accent={THEME.muted} />
          </div>
        )}

        {data.perProduct.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <s-heading>Before → after, by product</s-heading>
            <s-table>
              <s-table-header-row>
                <s-table-header>Product</s-table-header>
                <s-table-header format="numeric">Images</s-table-header>
                <s-table-header format="numeric">Before</s-table-header>
                <s-table-header format="numeric">After</s-table-header>
                <s-table-header format="numeric">Saved</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {data.perProduct.map((p) => (
                  <s-table-row key={p.productId}>
                    <s-table-cell>{p.title}</s-table-cell>
                    <s-table-cell>{p.images}</s-table-cell>
                    <s-table-cell>{formatBytes(p.before)}</s-table-cell>
                    <s-table-cell>{formatBytes(p.after)}</s-table-cell>
                    <s-table-cell>
                      <s-badge tone="success">−{percentSaved(p.before, p.after)}%</s-badge>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </div>
        )}
      </s-section>

      {/* ---------------- Features ---------------- */}
      <s-section heading="Your tools">
        <div className="cc-grid">
          <FeatureCard
            icon="🖼️"
            title="WebP conversion"
            status={data.features.autoOptimize ? "Auto-on" : data.optimized > 0 ? "Active" : "Not used yet"}
            tone={data.features.autoOptimize || data.optimized > 0 ? "success" : "neutral"}
            text="Shrinks images up to 80% with no visible quality loss. Originals are backed up."
            href="/app/optimize"
            cta={data.optimized > 0 ? "Optimize more" : "Optimize images"}
          />
          <FeatureCard
            icon="🤖"
            title="AI alt text"
            status={data.features.aiProvider === "none" ? "Add a key" : data.results.altWritten > 0 ? "Active" : "Ready"}
            tone={data.features.aiProvider === "none" ? "warning" : "success"}
            text="Gemini looks at each photo and writes a short, accurate description for SEO and accessibility."
            href={data.features.aiProvider === "none" ? "/app/settings" : "/app/speed"}
            cta={data.features.aiProvider === "none" ? "Add Gemini key" : "Write alt text"}
          />
          <FeatureCard
            icon="🏷️"
            title="SEO filenames"
            status={data.results.renamed > 0 ? `${data.results.renamed} renamed` : (data.summary?.["messy-filename"] ?? 0) > 0 ? `${data.summary?.["messy-filename"]} to fix` : "Ready"}
            tone={(data.summary?.["messy-filename"] ?? 0) > 0 ? "warning" : "success"}
            text="Renames IMG_1234 or images_1_… to descriptive names Google understands. Free."
            href="/app/speed"
            cta="Rename files"
          />
          <FeatureCard
            icon="⚡"
            title="Speed report"
            status={data.summary ? "Scanned" : "Not scanned"}
            tone={data.summary ? "success" : "info"}
            text="Image audit plus Google PageSpeed for your homepage, with one-click fixes."
            href="/app/speed"
            cta={data.summary ? "Open report" : "Scan my store"}
          />
        </div>
      </s-section>

      {data.scanned > 0 && (
        <s-section heading="Recent jobs">
          {data.recentJobs.length === 0 ? (
            <s-paragraph>No jobs yet. When you optimize images, progress shows up here.</s-paragraph>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header>Job</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header format="numeric">Done</s-table-header>
                <s-table-header format="numeric">Skipped</s-table-header>
                <s-table-header format="numeric">Failed</s-table-header>
                <s-table-header>Started</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {data.recentJobs.map((j) => (
                  <s-table-row key={j.id}>
                    <s-table-cell>
                      {j.type === "restore" ? "Restore" : j.type === "auto_optimize" ? "Auto-optimize" : "Optimize"}
                      {j.testMode ? " (test)" : ""}
                    </s-table-cell>
                    <s-table-cell>
                      <s-badge tone={toneFor(j.status)}>{j.status}</s-badge>
                    </s-table-cell>
                    <s-table-cell>
                      {j.succeeded}/{j.total}
                    </s-table-cell>
                    <s-table-cell>{j.skipped}</s-table-cell>
                    <s-table-cell>{j.failed}</s-table-cell>
                    <s-table-cell>{new Date(j.createdAt).toLocaleString()}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </s-section>
      )}

      <s-section slot="aside" heading="Safe by default 🛡️">
        <s-unordered-list>
          <s-list-item>Originals are backed up and verified before any change.</s-list-item>
          <s-list-item>New images are checked before they replace the old ones.</s-list-item>
          <s-list-item>Restore any image from the Backups page.</s-list-item>
        </s-unordered-list>
      </s-section>
      <s-section slot="aside" heading="Tip 💡">
        <s-paragraph>Rescan after adding new products. Turn on Auto-optimize in Settings to convert new images automatically.</s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};