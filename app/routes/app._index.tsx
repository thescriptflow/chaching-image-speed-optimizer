import { useEffect } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { formatBytes, percentSaved } from "../lib/format";
import { authenticate } from "../shopify.server";
import { getDashboardStats, getSettings } from "../services/store.server";
import { getSpeedReport } from "../services/speed-report.server";
import { estimateSecondsSaved } from "../lib/audit";
import { scoreTone } from "../lib/pagespeed";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  await getSettings(session.shop); // creates defaults + free-tier credits on first visit
  const [stats, report] = await Promise.all([getDashboardStats(session.shop), getSpeedReport(session.shop)]);
  return {
    ...stats,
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

function toneFor(status: string) {
  if (status === "completed") return "success";
  if (status === "failed") return "critical";
  return "info";
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();

  // Poll while a job is running so progress updates live.
  const active = !!data.activeJob;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => revalidator.revalidate(), 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const savedPct = percentSaved(data.originalBytes, data.originalBytes - data.bytesSaved);

  return (
    <s-page heading="Dashboard">
      <s-button slot="primary-action" href="/app/optimize">
        Optimize images
      </s-button>

      <BrandHeader subtitle="Lighter images, faster pages, better image SEO." />

      {data.activeJob && (
        <s-banner tone="info" heading="Optimization in progress">
          <s-paragraph>
            {data.activeJob.type === "restore" ? "Restoring" : data.activeJob.type === "auto_optimize" ? "Auto-optimizing" : "Optimizing"}{" "}
            {data.activeJob.processed} of {data.activeJob.total} images. You can leave this page; the job
            keeps running.
          </s-paragraph>
        </s-banner>
      )}

      {data.credits < 1 && (
        <s-banner tone="warning" heading="You're out of credits">
          <s-paragraph>Optimization and auto-optimize are paused until you add credits. Free credits top up to 100 at the start of each month.</s-paragraph>
          <s-button slot="secondary-actions" href="/app/plans">See plans</s-button>
        </s-banner>
      )}

      {!data.speed.hasAudit && (
        <s-banner tone="info" heading="Find what slows your store down">
          <s-paragraph>Scan every product image for oversized files, non-WebP formats, missing alt text and messy filenames.</s-paragraph>
          <s-button slot="secondary-actions" href="/app/speed" variant="primary">Scan my store</s-button>
        </s-banner>
      )}

      <s-section heading="Overview">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Images scanned</s-text>
            <s-heading>{data.scanned}</s-heading>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Optimizations (all time)</s-text>
            <s-heading>{data.lifetimeOptimized}</s-heading>
            <s-text color="subdued">{data.optimized} currently optimized</s-text>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Space saved</s-text>
            <s-heading>{formatBytes(data.bytesSaved)}</s-heading>
            {savedPct > 0 && <s-text color="subdued">{savedPct}% smaller</s-text>}
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Credits left</s-text>
            <s-heading>{data.credits}</s-heading>
            <s-text color="subdued">1 credit = 1 optimized image</s-text>
          </s-box>
        </s-grid>
      </s-section>

      <s-section heading="Speed & SEO">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Mobile speed score</s-text>
            <s-heading>{data.speed.score ?? "-"}</s-heading>
            {data.speed.score != null && (
              <s-badge tone={data.speed.passwordProtected ? "neutral" : scoreTone(data.speed.score)}>
                {data.speed.passwordProtected ? "password page" : "homepage"}
              </s-badge>
            )}
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Images with issues</s-text>
            <s-heading>{data.speed.flagged ?? "-"}</s-heading>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Saved so far</s-text>
            <s-heading>{formatBytes(data.speed.saved)}</s-heading>
            <s-text color="subdued">about {estimateSecondsSaved(data.speed.saved)} s on 4G (estimate)</s-text>
          </s-box>
        </s-grid>
        <s-button href="/app/speed">Open Speed report</s-button>
      </s-section>

      {data.scanned === 0 ? (
        <s-section heading="Get started">
          <s-paragraph>
            Pick a few products and run a test on one of them first. Every original image is backed up
            before anything changes, and you can restore it with one click.
          </s-paragraph>
          <s-button href="/app/optimize" variant="primary">
            Choose products
          </s-button>
        </s-section>
      ) : (
        <s-section heading="Recent jobs">
          {data.recentJobs.length === 0 ? (
            <s-paragraph>No jobs yet.</s-paragraph>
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

      <s-section slot="aside" heading="Safe by default">
        <s-unordered-list>
          <s-list-item>Originals are backed up and verified before any change.</s-list-item>
          <s-list-item>New images are checked before they replace the old ones.</s-list-item>
          <s-list-item>Restore any image from the Backups page.</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
