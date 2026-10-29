import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { AUDIT_ROW_CAP, estimateSecondsSaved, ISSUE_LABEL, type AuditRow, type AuditSummary, type Issue } from "../lib/audit";
import { describeError } from "../lib/errors";
import { formatBytes, percentSaved } from "../lib/format";
import { PSI_KEY_URL, scoreTone } from "../lib/pagespeed";
import { authenticate } from "../shopify.server";
import { JobStartError } from "../services/jobs.server";
import { fixFromReport, getSpeedReport, refreshAuditAfterJobs, startAudit, startSpeedTests, type FixOutcome } from "../services/speed-report.server";
import { getCreditBalance, getSettings } from "../services/store.server";

/** Shopify's nodes(ids:) accepts up to 250 ids, which bounds one Fix-all run. */
const FIX_BATCH = 250;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  await refreshAuditAfterJobs(shop, admin).catch((err) => console.error("[speed-report] refresh after jobs failed", err));
  const [report, settings, credits] = await Promise.all([getSpeedReport(shop), getSettings(shop), getCreditBalance(shop)]);
  const a = report.audit;
  return {
    credits,
    rateLimited: report.rateLimited,
    keySource: report.keySource,
    templates: { alt: settings.applyAltText, filename: settings.applyFilename },
    audit: a
      ? {
          status: a.status,
          error: a.error,
          createdAt: a.createdAt.toISOString(),
          productCount: a.productCount,
          imageCount: a.imageCount,
          totalBytes: a.totalBytes,
          summary: JSON.parse(a.summary) as Partial<AuditSummary>,
          rows: JSON.parse(a.rows) as AuditRow[],
        }
      : null,
    weight: report.weight,
    latestHome: report.latestHome && { score: report.latestHome.score, createdAt: report.latestHome.createdAt.toISOString() },
    firstHome: report.firstHome && { score: report.firstHome.score, createdAt: report.firstHome.createdAt.toISOString() },
    tests: report.tests.map((t) => ({
      id: t.id, url: t.url, pageType: t.pageType, status: t.status, score: t.score, lcpMs: t.lcpMs, fcpMs: t.fcpMs,
      tbtMs: t.tbtMs, cls: t.cls, speedIndexMs: t.speedIndexMs, passwordProtected: t.passwordProtected,
      error: t.error, createdAt: t.createdAt.toISOString(),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  try {
    if (intent === "audit") {
      await startAudit(shop);
      return { ok: true, message: "Scanning your product images. This page updates by itself." };
    }
    if (intent === "speed") {
      await startSpeedTests(shop, admin);
      return { ok: true, message: "Speed test started. Google takes about 20 to 40 seconds per page." };
    }
    if (intent === "fix") {
      const productIds = [...new Set(form.getAll("productId").map(String).filter(Boolean))];
      const batch = productIds.slice(0, FIX_BATCH);
      const credits = await getCreditBalance(shop);
      const outcomes = await fixFromReport({ shop, admin, productIds: batch, credits });
      const more = productIds.length - batch.length;
      const fixed = outcomes.filter((o) => o.tone === "success").length;
      const anyBad = outcomes.some((o) => o.tone === "critical" || o.tone === "warning");
      return {
        ok: !anyBad || fixed > 0,
        message:
          batch.length === 1
            ? outcomes[0]?.message ?? "Done."
            : `Fixed ${fixed} of ${batch.length} product(s). Free alt/filename fixes are applied now; WebP conversions run in the background (see Dashboard).${more > 0 ? ` Run Fix all again for the remaining ${more}.` : ""}`,
        outcomes,
      };
    }
    return { ok: false, message: "Unknown action" };
  } catch (err) {
    if (err instanceof Response) throw err;
    if (!(err instanceof JobStartError)) console.error("[speed-report] action failed", err);
    return { ok: false, message: describeError(err) };
  }
};

const ms = (v: number | null) => (v == null ? "-" : `${(v / 1000).toFixed(1)} s`);
const day = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

export default function SpeedReport() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const nav = useNavigation();
  const revalidator = useRevalidator();
  const pending = nav.state !== "idle" ? String(nav.formData?.get("intent") ?? "") : "";
  const [filter, setFilter] = useState<"all" | Issue>("all");

  const auditRunning = data.audit?.status === "running";
  const speedRunning = data.tests.some((t) => t.status === "running");
  useEffect(() => {
    if (!auditRunning && !speedRunning) return;
    const t = setInterval(() => revalidator.revalidate(), 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditRunning, speedRunning]);

  const rows = useMemo(
    () => (data.audit?.rows ?? []).filter((r) => filter === "all" || r.issues.includes(filter)),
    [data.audit, filter],
  );
  const shown = rows.slice(0, 200);
  const fixProductIds = [...new Set(rows.map((r) => r.productId))];

  const saved = Math.max(0, data.weight.before - data.weight.after);
  const pct = percentSaved(data.weight.before, data.weight.after);
  const latestPassword = data.tests.find((t) => t.status === "completed")?.passwordProtected;
  const s = data.audit?.summary ?? {};
  const outcomes: FixOutcome[] = (result && "outcomes" in result ? result.outcomes : undefined) ?? [];
  const outcomeBy = new Map(outcomes.map((o) => [o.productId, o]));
  const okTests = data.tests.filter((t) => t.status !== "failed");
  const failed = data.tests.filter((t) => t.status === "failed");
  const failedCount = failed.length;
  const lastError = failed[0]?.error ?? "";

  return (
    <s-page heading="Speed & SEO report">
      <BrandHeader subtitle="See what slows your store down, then fix it in one click." />

      {result?.message && (
        <s-banner tone={result.ok ? "success" : "critical"}>
          <s-paragraph>{result.message}</s-paragraph>
          {outcomes.length > 1 && outcomes.some((o) => o.tone !== "success") && (
            <s-unordered-list>
              {outcomes.filter((o) => o.tone !== "success").slice(0, 20).map((o) => (
                <s-list-item key={o.productId}>{o.title}: {o.message}</s-list-item>
              ))}
            </s-unordered-list>
          )}
        </s-banner>
      )}

      {/* ---------------- Page speed ---------------- */}
      <s-section heading="Page speed (Google PageSpeed Insights, mobile)">
        <s-stack direction="block" gap="base">
          {data.rateLimited && (
            <s-banner tone="warning" heading="Google limited the speed test">
              <s-paragraph>
                {data.keySource === "none"
                  ? "Google's free shared quota for tests without an API key is used up, so it refused the request. A free personal key fixes this (about 25,000 tests per day)."
                  : "Google refused the request because the PageSpeed API key's quota is used up. Wait a while, or use another key."}
              </s-paragraph>
              <s-ordered-list>
                <s-list-item>Open <s-link href={PSI_KEY_URL} target="_blank">Google's PageSpeed Insights "Get started" page</s-link> and click <s-text type="strong">Get a Key</s-text> (sign in with a Google account, pick or create a project).</s-list-item>
                <s-list-item>Copy the key and paste it into <s-link href="/app/settings">Settings &gt; PageSpeed API key</s-link>, then Save.</s-list-item>
                <s-list-item>Come back here and click Run speed test.</s-list-item>
              </s-ordered-list>
              <s-paragraph>Alternative for developers: add a line <s-text type="strong">PAGESPEED_API_KEY=your-key</s-text> to the .env file in the project folder and restart app dev.</s-paragraph>
            </s-banner>
          )}
          {latestPassword && (
            <s-banner tone="warning" heading="Your storefront is password protected">
              <s-paragraph>
                Google scored the password page, not your real storefront, so this score is not meaningful. Development
                stores always have a password. On a live store, remove it in Online Store &gt; Preferences, then run the test again.
              </s-paragraph>
            </s-banner>
          )}
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
            <s-box padding="base" borderWidth="base" borderRadius="base">
              <s-text color="subdued">Latest homepage score</s-text>
              <s-heading>{data.latestHome?.score ?? "-"}</s-heading>
              {data.latestHome && (
                <s-badge tone={scoreTone(data.latestHome.score)}>{day(data.latestHome.createdAt)}</s-badge>
              )}
            </s-box>
            <s-box padding="base" borderWidth="base" borderRadius="base">
              <s-text color="subdued">First measured score</s-text>
              <s-heading>{data.firstHome?.score ?? "-"}</s-heading>
              {data.firstHome && data.latestHome && data.firstHome.score != null && data.latestHome.score != null && (
                <s-text color="subdued">
                  Change: {data.latestHome.score - data.firstHome.score >= 0 ? "+" : ""}
                  {data.latestHome.score - data.firstHome.score}
                </s-text>
              )}
            </s-box>
          </s-grid>
          <Form method="post">
            <input type="hidden" name="intent" value="speed" />
            <s-button type="submit" variant="primary" {...(pending === "speed" || speedRunning ? { loading: true } : {})}>
              {speedRunning ? "Testing (20 to 40 seconds)..." : "Run speed test"}
            </s-button>
          </Form>
          {failedCount > 0 && (
            <s-text color="subdued">
              {failedCount} failed run(s) hidden. Last error: {lastError}
            </s-text>
          )}
          {okTests.length > 0 && (
            <s-table>
              <s-table-header-row>
                <s-table-header>When</s-table-header>
                <s-table-header>Page</s-table-header>
                <s-table-header>Score</s-table-header>
                <s-table-header>LCP</s-table-header>
                <s-table-header>FCP</s-table-header>
                <s-table-header>TBT</s-table-header>
                <s-table-header>CLS</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {okTests.map((t) => (
                  <s-table-row key={t.id}>
                    <s-table-cell>{day(t.createdAt)}</s-table-cell>
                    <s-table-cell>{t.pageType === "home" ? "Homepage" : "Product page"}{t.passwordProtected ? " (password page)" : ""}</s-table-cell>
                    <s-table-cell>
                      {t.status === "running" ? (
                        <s-badge tone="info">running</s-badge>
                      ) : t.status === "failed" ? (
                        <s-badge tone="critical">{t.error ?? "failed"}</s-badge>
                      ) : (
                        <s-badge tone={scoreTone(t.score)}>{String(t.score ?? "-")}</s-badge>
                      )}
                    </s-table-cell>
                    <s-table-cell>{ms(t.lcpMs)}</s-table-cell>
                    <s-table-cell>{ms(t.fcpMs)}</s-table-cell>
                    <s-table-cell>{t.tbtMs == null ? "-" : `${t.tbtMs} ms`}</s-table-cell>
                    <s-table-cell>{t.cls ?? "-"}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </s-section>

      {/* ---------------- Weight ---------------- */}
      <s-section heading="Image weight and savings">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Before (optimized images)</s-text>
            <s-heading>{formatBytes(data.weight.before)}</s-heading>
            <s-text color="subdued">{data.weight.optimizedImages} image(s)</s-text>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">After</s-text>
            <s-heading>{formatBytes(data.weight.after)}</s-heading>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Saved</s-text>
            <s-heading>{formatBytes(saved)}</s-heading>
            <s-text color="subdued">{pct}% smaller</s-text>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Estimated download time saved</s-text>
            <s-heading>{estimateSecondsSaved(saved)} s</s-heading>
            <s-text color="subdued">Estimate: time to download the saved bytes on a typical 4G connection (9 Mbps). Real gains depend on the page and visitor.</s-text>
          </s-box>
        </s-grid>
      </s-section>

      {/* ---------------- Audit ---------------- */}
      <s-section heading="Image audit">
        <s-stack direction="block" gap="base">
          <s-stack direction="inline" gap="base">
            <Form method="post">
              <input type="hidden" name="intent" value="audit" />
              <s-button type="submit" variant={data.audit ? "secondary" : "primary"} {...(pending === "audit" || auditRunning ? { loading: true } : {})}>
                {data.audit ? "Scan again" : "Scan my store"}
              </s-button>
            </Form>
            {data.audit?.status === "completed" && fixProductIds.length > 0 && (
              <Form method="post">
                <input type="hidden" name="intent" value="fix" />
                {fixProductIds.map((id) => (
                  <input key={id} type="hidden" name="productId" value={id} />
                ))}
                <s-button type="submit" variant="primary" {...(pending === "fix" ? { loading: true } : {})}>
                  Fix all{filter === "all" ? "" : ` (${ISSUE_LABEL[filter]})`}: {fixProductIds.length} product(s)
                </s-button>
              </Form>
            )}
          </s-stack>

          <s-paragraph>
            Fixing does two things. Missing alt text and messy filenames are fixed right away for free, using the templates in
            {" "}<s-link href="/app/settings">Settings</s-link>. Images that are oversized or not WebP are converted to WebP in the
            background (1 credit per image, original backed up). Fixed rows disappear from the list. You have{" "}
            {data.credits.toLocaleString("en-US")} credits.
          </s-paragraph>
          {data.credits < 1 && (
            <s-banner tone="warning" heading="Out of credits">
              <s-paragraph>WebP conversion is paused until you add credits. Alt text and filename fixes still work (free).</s-paragraph>
              <s-button slot="secondary-actions" href="/app/plans">See plans</s-button>
            </s-banner>
          )}

          {!data.audit && <s-paragraph>No scan yet. Click Scan my store to check every product image.</s-paragraph>}
          {auditRunning && <s-banner tone="info"><s-paragraph>Scanning your product images...</s-paragraph></s-banner>}
          {data.audit?.status === "failed" && (
            <s-banner tone="critical" heading="Scan failed"><s-paragraph>{data.audit.error}</s-paragraph></s-banner>
          )}

          {data.audit?.status === "completed" && (
            <>
              <s-text color="subdued">
                Last scan {day(data.audit.createdAt)}: {data.audit.imageCount} images on {data.audit.productCount} products,
                {" "}{formatBytes(data.audit.totalBytes)} total.
              </s-text>
              <s-grid gridTemplateColumns="repeat(auto-fit, minmax(150px, 1fr))" gap="base">
                {(["oversized", "not-webp", "missing-alt", "messy-filename"] as Issue[]).map((k) => (
                  <s-box key={k} padding="base" borderWidth="base" borderRadius="base">
                    <s-text color="subdued">{ISSUE_LABEL[k]}</s-text>
                    <s-heading>{s[k] ?? 0}</s-heading>
                  </s-box>
                ))}
              </s-grid>
              <s-select label="Show" value={filter} onChange={(e) => setFilter((e.currentTarget as unknown as { value: string }).value as "all" | Issue)}>
                <s-option value="all">All flagged images ({data.audit.rows.length})</s-option>
                {(Object.keys(ISSUE_LABEL) as Issue[]).map((k) => (
                  <s-option key={k} value={k}>{ISSUE_LABEL[k]} ({s[k] ?? 0})</s-option>
                ))}
              </s-select>
              {rows.length === 0 ? (
                <s-paragraph>No images with this issue. Nice!</s-paragraph>
              ) : (
                <s-table>
                  <s-table-header-row>
                    <s-table-header>Image</s-table-header>
                    <s-table-header>Product</s-table-header>
                    <s-table-header>Size</s-table-header>
                    <s-table-header>Issues</s-table-header>
                    <s-table-header>Fix</s-table-header>
                  </s-table-header-row>
                  <s-table-body>
                    {shown.map((r) => (
                      <s-table-row key={r.mediaId}>
                        <s-table-cell>
                          <s-stack direction="inline" gap="small-200">
                            <s-thumbnail src={`${r.url}${r.url.includes("?") ? "&" : "?"}width=80`} alt={r.filename} size="small" />
                            <s-text>{r.filename}</s-text>
                          </s-stack>
                        </s-table-cell>
                        <s-table-cell>{r.productTitle}</s-table-cell>
                        <s-table-cell>{formatBytes(r.bytes)}{r.width ? ` · ${r.width}px` : ""}</s-table-cell>
                        <s-table-cell>
                          <s-stack direction="inline" gap="small-200">
                            {r.issues.map((i) => <s-badge key={i} tone={i === "oversized" ? "critical" : "warning"}>{ISSUE_LABEL[i]}</s-badge>)}
                          </s-stack>
                        </s-table-cell>
                        <s-table-cell>
                          <Form method="post">
                            <input type="hidden" name="intent" value="fix" />
                            <input type="hidden" name="productId" value={r.productId} />
                            <s-button type="submit" variant="tertiary" {...(pending === "fix" && nav.formData?.getAll("productId").length === 1 && nav.formData?.get("productId") === r.productId ? { loading: true } : {})}>Fix product</s-button>
                          </Form>
                          {outcomeBy.get(r.productId) && (
                            <s-badge tone={outcomeBy.get(r.productId)!.tone === "success" ? "success" : outcomeBy.get(r.productId)!.tone === "info" ? "info" : "critical"}>
                              {outcomeBy.get(r.productId)!.message}
                            </s-badge>
                          )}
                        </s-table-cell>
                      </s-table-row>
                    ))}
                  </s-table-body>
                </s-table>
              )}
              {rows.length > shown.length && <s-text color="subdued">Showing the first {shown.length} of {rows.length}.</s-text>}
              {data.audit.rows.length >= AUDIT_ROW_CAP && <s-text color="subdued">Only the first {AUDIT_ROW_CAP} flagged images are stored per scan.</s-text>}
            </>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
