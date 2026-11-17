// app/routes/app.optimize.tsx
import { useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { TEST_MODE_PRODUCT_LIMIT } from "../lib/constants";
import { formatBytes, percentSaved } from "../lib/format";
import { describeSkipReason } from "../lib/skip-reasons";
import { authenticate } from "../shopify.server";
import { JobStartError, previewSavings, startOptimizeJob } from "../services/jobs.server";
import { listProductImages } from "../services/shopify/products.server";
import { getCreditBalance, getSettings } from "../services/store.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const after = url.searchParams.get("after");
  const scope = url.searchParams.get("scope");
  const rawProductIds = url.searchParams.get("productIds") ?? "";
  const preselectedIds = rawProductIds
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  const settings = await getSettings(session.shop);
  const [page, credits] = await Promise.all([
    listProductImages(admin, {
      first: scope === "all" ? 50 : 20,
      after,
      query: q ? `title:*${q.replace(/[^\p{L}\p{N} _-]/gu, "")}*` : null,
    }),
    getCreditBalance(session.shop),
  ]);

  const products = new Map<
    string,
    { id: string; title: string; count: number; bytes: number; thumb: string; webp: number }
  >();
  for (const img of page.images) {
    const p = products.get(img.productId) ?? {
      id: img.productId,
      title: img.productTitle,
      count: 0,
      bytes: 0,
      thumb: img.url,
      webp: 0,
    };
    p.count++;
    p.bytes += img.fileSize ?? 0;
    if (img.mimeType === "image/webp") p.webp++;
    products.set(img.productId, p);
  }

  const productList = [...products.values()];
  const initialSelectedIds =
    scope === "all"
      ? productList.map((p) => p.id)
      : preselectedIds.filter((id) => products.has(id));

  return {
    q,
    credits,
    defaultQuality: settings.quality,
    products: productList,
    hasNextPage: page.hasNextPage,
    endCursor: page.endCursor,
    initialSelectedIds,
    fromOnboarding: scope === "all" || preselectedIds.length > 0,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const productIds = form.getAll("productIds").map(String);
  const quality = Number(form.get("quality")) || undefined;
  const testMode = form.get("testMode") === "true";

  try {
    if (intent === "preview") {
      if (productIds.length === 0) throw new JobStartError("Select at least one product.");
      const ids = testMode ? productIds.slice(0, TEST_MODE_PRODUCT_LIMIT) : productIds;
      const rows = await previewSavings({ admin, shop: session.shop, productIds: ids, quality });
      return { intent: "preview" as const, ok: true as const, rows };
    }
    const job = await startOptimizeJob({ shop: session.shop, admin, productIds, quality, testMode });
    return { intent: "optimize" as const, ok: true as const, jobId: job.id, total: job.total, testMode };
  } catch (err) {
    if (err instanceof JobStartError) return { intent, ok: false as const, error: err.message };
    throw err;
  }
};

export default function Optimize() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(data.initialSelectedIds)
  );
  const [quality, setQuality] = useState(String(data.defaultQuality));
  const [testMode, setTestMode] = useState(!data.fromOnboarding);

  const busy = fetcher.state !== "idle";
  const allSelected = data.products.length > 0 && selected.size === data.products.length;
  const effective = testMode ? Math.min(selected.size, TEST_MODE_PRODUCT_LIMIT) : selected.size;

  const submit = (intent: "preview" | "optimize") => {
    const fd = new FormData();
    fd.set("intent", intent);
    fd.set("quality", quality);
    fd.set("testMode", String(testMode));
    const ids = [...selected];
    (testMode ? ids.slice(0, TEST_MODE_PRODUCT_LIMIT) : ids).forEach((id) => fd.append("productIds", id));
    fetcher.submit(fd, { method: "post" });
  };

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const previewTotals = useMemo(() => {
    const d = fetcher.data;
    if (!d || d.intent !== "preview" || !d.ok) return null;
    const orig = d.rows.reduce((n, r) => n + (r.estimatedBytes != null ? r.originalBytes : 0), 0);
    const est = d.rows.reduce((n, r) => n + (r.estimatedBytes ?? 0), 0);
    return { orig, est };
  }, [fetcher.data]);

  const result = fetcher.data;

  return (
    <s-page heading="Optimize">
      <BrandHeader subtitle={`${data.credits} credits left. Originals are backed up before every change.`} />

      {data.fromOnboarding && selected.size > 0 && !result && (
        <s-banner tone="info" heading="Products ready to optimize">
          <s-paragraph>
            {selected.size} product(s) from your setup are pre-selected below. Click{" "}
            <s-text type="strong">Optimize ({effective} product{effective === 1 ? "" : "s"})</s-text> to start compressing now, or preview savings first.
          </s-paragraph>
        </s-banner>
      )}

      {result && !result.ok && (
        <s-banner tone="critical" heading="Could not continue">
          <s-paragraph>{result.error}</s-paragraph>
        </s-banner>
      )}
      {result?.ok && result.intent === "optimize" && (
        <s-banner tone="success" heading={result.testMode ? "Test run started" : "Optimization started"}>
          <s-paragraph>
            Processing {result.total} image(s). Follow progress on the <s-link href="/app">Dashboard</s-link>, and
            undo anything from <s-link href="/app/backups">Backups</s-link>.
          </s-paragraph>
        </s-banner>
      )}

      <s-section heading="1. Choose products">
        <s-stack direction="block" gap="base">
          <form method="get">
            <s-stack direction="inline" gap="base" alignItems="end">
              <s-search-field label="Search products" name="q" value={data.q} placeholder="Search by title" />
              <s-button type="submit">Search</s-button>
              {data.q && <s-button variant="tertiary" href="/app/optimize">Clear</s-button>}
            </s-stack>
          </form>

          {data.products.length === 0 ? (
            <s-paragraph>No products with images were found.</s-paragraph>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header>
                  <s-checkbox
                    accessibilityLabel="Select all products on this page"
                    checked={allSelected}
                    onChange={(e) =>
                      setSelected(e.currentTarget.checked ? new Set(data.products.map((p) => p.id)) : new Set())
                    }
                  />
                </s-table-header>
                <s-table-header>Image</s-table-header>
                <s-table-header>Product</s-table-header>
                <s-table-header format="numeric">Images</s-table-header>
                <s-table-header format="numeric">Total size</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {data.products.map((p) => (
                  <s-table-row key={p.id}>
                    <s-table-cell>
                      <s-checkbox
                        accessibilityLabel={`Select ${p.title}`}
                        checked={selected.has(p.id)}
                        onChange={(e) => toggle(p.id, e.currentTarget.checked)}
                      />
                    </s-table-cell>
                    <s-table-cell>
                      <s-thumbnail src={p.thumb} alt={p.title} size="small" />
                    </s-table-cell>
                    <s-table-cell>{p.title}</s-table-cell>
                    <s-table-cell>
                      {p.count}
                      {p.webp > 0 ? ` (${p.webp} WebP)` : ""}
                    </s-table-cell>
                    <s-table-cell>{p.bytes ? formatBytes(p.bytes) : "-"}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}

          <s-stack direction="inline" gap="base">
            <s-button variant="tertiary" href="/app/optimize">First page</s-button>
            {data.hasNextPage && data.endCursor && (
              <s-button
                variant="tertiary"
                href={`/app/optimize?${new URLSearchParams({ ...(data.q ? { q: data.q } : {}), after: data.endCursor })}`}
              >
                Next page
              </s-button>
            )}
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading="2. Choose settings">
        <s-stack direction="block" gap="base">
          <s-number-field
            label="WebP quality (1-100)"
            value={quality}
            min={1}
            max={100}
            step={1}
            details="Preview first to see the size difference."
            onInput={(e) => setQuality(e.currentTarget.value)}
          />
          <s-checkbox
            label={`Test on ${TEST_MODE_PRODUCT_LIMIT} product first`}
            details="Only the first selected product is changed, so you can check the result in your store."
            checked={testMode}
            onChange={(e) => setTestMode(e.currentTarget.checked)}
          />
          <s-text color="subdued">
            Alt text and filename templates are applied if enabled in <s-link href="/app/settings">Settings</s-link>.
          </s-text>
        </s-stack>
      </s-section>

      <s-section heading="3. Preview and run">
        <s-stack direction="block" gap="base">
          <s-stack direction="inline" gap="base">
            <s-button disabled={selected.size === 0 || busy} onClick={() => submit("preview")}>
              Preview savings
            </s-button>
            <s-button
              variant="primary"
              disabled={selected.size === 0 || busy || data.credits < 1}
              onClick={() => submit("optimize")}
            >
              {testMode ? "Run test" : "Optimize"} ({effective} product{effective === 1 ? "" : "s"})
            </s-button>
          </s-stack>
          {data.credits < 1 && (
            <s-banner tone="warning" heading="Out of credits">
              <s-paragraph>You have no credits left, so new optimizations are paused. Free credits top up to 100 at the start of each month.</s-paragraph>
              <s-button slot="secondary-actions" href="/app/plans">Buy credits</s-button>
            </s-banner>
          )}

          {result?.ok && result.intent === "preview" && (
            <s-stack direction="block" gap="base">
              {previewTotals && previewTotals.orig > 0 && (
                <s-banner tone="info" heading="Estimated savings">
                  <s-paragraph>
                    {formatBytes(previewTotals.orig)} → {formatBytes(previewTotals.est)} (
                    {percentSaved(previewTotals.orig, previewTotals.est)}% smaller) for the first{" "}
                    {result.rows.length} image(s). Nothing was changed.
                  </s-paragraph>
                </s-banner>
              )}
              <s-table>
                <s-table-header-row>
                  <s-table-header>Product</s-table-header>
                  <s-table-header format="numeric">Original</s-table-header>
                  <s-table-header format="numeric">As WebP</s-table-header>
                  <s-table-header>Alt text</s-table-header>
                  <s-table-header>Filename</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {result.rows.map((r) => (
                    <s-table-row key={r.mediaId}>
                      <s-table-cell>{r.productTitle}</s-table-cell>
                      <s-table-cell>{formatBytes(r.originalBytes)}</s-table-cell>
                      <s-table-cell>
                        {r.estimatedBytes != null ? (
                          <>
                            {formatBytes(r.estimatedBytes)} (-{percentSaved(r.originalBytes, r.estimatedBytes)}%)
                          </>
                        ) : (
                          <s-badge>{describeSkipReason(r.skipReason ?? "")}</s-badge>
                        )}
                      </s-table-cell>
                      <s-table-cell>
                        {r.newAlt ? `${r.currentAlt || "(none)"} → ${r.newAlt}` : "unchanged"}
                      </s-table-cell>
                      <s-table-cell>
                        {r.newFilename ? `${r.currentFilename} → ${r.newFilename}` : "unchanged"}
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            </s-stack>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};