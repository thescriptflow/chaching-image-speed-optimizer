import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { AUDIT_ROW_CAP, estimateSecondsSaved, ISSUE_LABEL, type AuditRow, type AuditSummary, type Issue } from "../lib/audit";
import { describeError } from "../lib/errors";
import { formatBytes, percentSaved } from "../lib/format";
import { PSI_KEY_URL, scoreTone } from "../lib/pagespeed";
import { AI_ALT_BATCH, AI_ALT_CREDITS, AI_ALT_MAX_CHARS, GEMINI_KEY_URL } from "../lib/ai-alt";
import { discardSuggestions, listOpenSuggestions, resolveAiProvider, saveSuggestions, startAltGeneration } from "../services/ai-alt.server";
import { reauditProducts } from "../services/speed-report.server";
import { authenticate } from "../shopify.server";
import { JobStartError } from "../services/jobs.server";
import { fixFromReport, getSpeedReport, markReportSeen, refreshAuditAfterJobs, startAudit, startSpeedTests, type FixOutcome } from "../services/speed-report.server";
import { getCreditBalance, getSettings } from "../services/store.server";

/** Shopify's nodes(ids:) accepts up to 250 ids, which bounds one Fix-all run. */
const FIX_BATCH = 250;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  await refreshAuditAfterJobs(shop, admin).catch((err) => console.error("[speed-report] refresh after jobs failed", err));
  const [report, settings, credits, suggestions, aiKey] = await Promise.all([
    getSpeedReport(shop), getSettings(shop), getCreditBalance(shop), listOpenSuggestions(shop), resolveAiProvider(shop),
  ]);
  const a = report.audit;
  if (a?.status === "completed" && !settings.onboardingSeenAt) await markReportSeen(shop).catch(() => undefined);
  return {
    credits,
    aiKeySource: aiKey.provider === "none" ? ("none" as const) : aiKey.source,
    aiProvider: aiKey.provider,
    suggestions: suggestions.map((g) => ({
      id: g.id, productTitle: g.productTitle, imageUrl: g.imageUrl, oldAlt: g.oldAlt, newAlt: g.newAlt,
      source: g.source, status: g.status, error: g.error,
    })),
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
    if (intent === "aiAlt") {
      const productIds = [...new Set(form.getAll("productId").map(String).filter(Boolean))];
      const mediaIds = form.getAll("mediaId").map(String).filter(Boolean);
      const r = await startAltGeneration({ shop, admin, productIds, mediaIds, includeGood: form.get("all") === "1" });
      if (r.created === 0) {
        return {
          ok: r.mode === "template" || !("skippedForCredits" in r) || r.skippedForCredits === 0,
          message: r.mode === "ai" && (await getCreditBalance(shop)) < AI_ALT_CREDITS
            ? "You're out of credits. AI alt text costs 1 credit per image."
            : r.alreadyQueued
              ? "These images already have alt text waiting for review below."
              : "The alt text on these images already looks good. Nothing to generate.",
        };
      }
      return {
        ok: true,
        message:
          r.mode === "template"
            ? `${r.created} alt text suggestion(s) made from your template (free; no OpenAI key set). Review them below, then Save.`
            : `Generating AI alt text for ${r.created} image(s) (1 credit each, only charged when it succeeds). Review below when ready.${r.skippedForCredits > 0 ? ` ${r.skippedForCredits} skipped: not enough credits.` : ""}${"remaining" in r && r.remaining ? ` Click again afterwards for the remaining ${r.remaining}.` : ""}`,
      };
    }
    if (intent === "altSave" || intent === "altDiscard") {
      const items: Array<{ id: string; alt: string }> = [];
      for (const [k, v] of form.entries()) if (k.startsWith("alt:")) items.push({ id: k.slice(4), alt: String(v) });
      const only = form.get("only");
      const chosen = only ? items.filter((i) => i.id === String(only)) : items;
      const ids = only ? [String(only)] : form.getAll("sid").map(String);
      if (intent === "altDiscard") {
        const n = await discardSuggestions(shop, ids);
        return { ok: true, message: `Discarded ${n} suggestion(s).` };
      }
      // Rename messy filenames from the new alt text unless the merchant unticked it.
      const renameMessy = form.get("renameSent") ? form.get("renameMessy") != null : true;
      const r = await saveSuggestions(shop, admin, chosen, { renameMessy });
      await reauditProducts(shop, admin, r.productIds).catch(() => undefined);
      return {
        ok: r.errors.length === 0 && r.renameErrors.length === 0,
        message:
          `Saved alt text on ${r.saved} image(s).` +
          (r.renamed.length ? ` Renamed messy filenames (free): ${r.renamed.map((x) => `${x.from} → ${x.to}`).join(", ")}.` : "") +
          (r.renameErrors.length ? ` Could not rename: ${r.renameErrors.slice(0, 5).join("; ")}.` : "") +
          (r.errors.length ? ` Failed: ${r.errors.slice(0, 5).join("; ")}` : ""),
      };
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
  const altRunning = data.suggestions.some((g) => g.status === "generating");
  const reviewable = data.suggestions.filter((g) => g.status === "pending");
  useEffect(() => {
    if (!auditRunning && !speedRunning && !altRunning) return;
    const t = setInterval(() => revalidator.revalidate(), 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditRunning, speedRunning, altRunning]);

  const rows = useMemo(
    () => (data.audit?.rows ?? []).filter((r) => filter === "all" || r.issues.includes(filter)),
    [data.audit, filter],
  );
  const shown = rows.slice(0, 200);
  const fixProductIds = [...new Set(rows.map((r) => r.productId))];
  const altRows = rows.filter((r) => r.issues.includes("missing-alt") || r.issues.includes("weak-alt"));
  const altLabel = data.aiKeySource === "none" ? "Suggest alt text (template)" : "Generate AI alt text";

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

      {/* ---------------- Alt text review ---------------- */}
      {(data.suggestions.length > 0 || data.aiKeySource === "none") && (
        <s-section heading="AI alt text">
          <s-stack direction="block" gap="base">
            {data.aiKeySource === "none" ? (
              <s-banner tone="info" heading="Turn on AI alt text">
                <s-paragraph>
                  Without an AI key, suggestions use your alt text template (free). With a free Google Gemini key, AI looks at each
                  photo and writes a description (up to {AI_ALT_MAX_CHARS} characters, using the product title and brand) for{" "}
                  {AI_ALT_CREDITS} app credit per image. Google's free tier costs you nothing.
                </s-paragraph>
                <s-ordered-list>
                  <s-list-item>Open <s-link href={GEMINI_KEY_URL} target="_blank">aistudio.google.com/apikey</s-link>, sign in with Google and click <s-text type="strong">Create API key</s-text>. Copy the key (starts with AIza).</s-list-item>
                  <s-list-item>Paste it in <s-link href="/app/settings">Settings &gt; Gemini API key</s-link> and click Save key.</s-list-item>
                </s-ordered-list>
                <s-paragraph>An OpenAI key also works (optional, paid by OpenAI), but Gemini is used first when both are set.</s-paragraph>
              </s-banner>
            ) : (
              <s-paragraph>
                {data.aiProvider === "gemini" ? "Google Gemini" : "OpenAI"} writes alt text from the photo, product title and brand.{" "}
                {AI_ALT_CREDITS} credit per image, charged only when generation succeeds. Images are done one at a time (a few seconds each)
                to stay within free limits. Nothing changes on your store until you click Save.
              </s-paragraph>
            )}
            {altRunning && <s-banner tone="info"><s-paragraph>Generating alt text... this page updates by itself.</s-paragraph></s-banner>}
            {data.suggestions.length > 0 && (
              <Form method="post">
                <s-stack direction="block" gap="base">
                  <s-table>
                    <s-table-header-row>
                      <s-table-header>Image</s-table-header>
                      <s-table-header>Current alt</s-table-header>
                      <s-table-header>New alt (you can edit)</s-table-header>
                    </s-table-header-row>
                    <s-table-body>
                      {data.suggestions.map((g) => (
                        <s-table-row key={g.id}>
                          <s-table-cell>
                            <s-stack direction="inline" gap="small-200">
                              <s-thumbnail src={`${g.imageUrl}${g.imageUrl.includes("?") ? "&" : "?"}width=80`} alt={g.productTitle} size="small" />
                              <s-text>{g.productTitle}</s-text>
                            </s-stack>
                          </s-table-cell>
                          <s-table-cell>{g.oldAlt ? g.oldAlt : <s-text color="subdued">(empty)</s-text>}</s-table-cell>
                          <s-table-cell>
                            {g.status === "generating" ? (
                              <s-badge tone="info">generating...</s-badge>
                            ) : g.status === "failed" ? (
                              <s-badge tone="critical">{`Failed (no credit used): ${g.error ?? "unknown error"}`}</s-badge>
                            ) : (
                              <>
                                <input type="hidden" name="sid" value={g.id} />
                                <s-text-field label="New alt text" labelAccessibilityVisibility="exclusive" name={`alt:${g.id}`} defaultValue={g.newAlt} />
                                <s-text color="subdued">{g.source === "gemini" ? "Gemini" : g.source === "openai" || g.source === "ai" ? "OpenAI" : "Template"} · {g.newAlt.length} chars</s-text>
                              </>
                            )}
                          </s-table-cell>
                        </s-table-row>
                      ))}
                    </s-table-body>
                  </s-table>
                  <input type="hidden" name="intent" value="altSave" />
                  <input type="hidden" name="renameSent" value="1" />
                  <s-checkbox name="renameMessy" defaultChecked label="Also rename messy filenames (IMG_1234, images_1_…) from the new alt text (free)" />
                  <s-button type="submit" variant="primary" disabled={reviewable.length === 0} {...(pending === "altSave" ? { loading: true } : {})}>
                    Save {reviewable.length} alt text(s) to Shopify
                  </s-button>
                </s-stack>
              </Form>
            )}
            {data.suggestions.some((g) => g.status !== "generating") && (
              <Form method="post">
                <input type="hidden" name="intent" value="altDiscard" />
                {data.suggestions.filter((g) => g.status !== "generating").map((g) => (
                  <input key={g.id} type="hidden" name="sid" value={g.id} />
                ))}
                <s-button type="submit" variant="tertiary">Discard all suggestions</s-button>
              </Form>
            )}
          </s-stack>
        </s-section>
      )}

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
            {data.audit?.status === "completed" && altRows.length > 0 && (
              <Form method="post">
                <input type="hidden" name="intent" value="aiAlt" />
                {[...new Set(altRows.map((r) => r.productId))].slice(0, 250).map((id) => (
                  <input key={id} type="hidden" name="productId" value={id} />
                ))}
                {altRows.slice(0, 250).map((r) => (
                  <input key={r.mediaId} type="hidden" name="mediaId" value={r.mediaId} />
                ))}
                <s-button type="submit" variant="secondary" {...(pending === "aiAlt" || altRunning ? { loading: true } : {})}>
                  {altLabel}: {Math.min(altRows.length, data.aiKeySource === "none" ? 250 : AI_ALT_BATCH)} image(s)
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
                {(["oversized", "not-webp", "missing-alt", "weak-alt", "messy-filename"] as Issue[]).map((k) => (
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
                          {(r.issues.includes("missing-alt") || r.issues.includes("weak-alt")) && (
                            <Form method="post">
                              <input type="hidden" name="intent" value="aiAlt" />
                              <input type="hidden" name="productId" value={r.productId} />
                              <input type="hidden" name="mediaId" value={r.mediaId} />
                              <s-button type="submit" variant="tertiary">{data.aiKeySource === "none" ? "Suggest alt" : "AI alt text"}</s-button>
                            </Form>
                          )}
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
