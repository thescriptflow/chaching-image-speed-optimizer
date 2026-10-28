import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { formatBytes, percentSaved } from "../lib/format";
import { authenticate } from "../shopify.server";
import { JobStartError, startRestoreJob } from "../services/jobs.server";
import { listRestorableImages } from "../services/store.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const images = await listRestorableImages(session.shop);
  return {
    images: images.map((i) => ({
      id: i.id,
      productTitle: i.productTitle,
      thumb: i.optimizedUrl ?? i.originalUrl,
      filename: i.originalFilename ?? "",
      originalBytes: i.originalBytes ?? 0,
      optimizedBytes: i.optimizedBytes ?? 0,
      updatedAt: i.updatedAt.toISOString(),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const imageIds = form.getAll("imageIds").map(String);
  try {
    const job = await startRestoreJob({ shop: session.shop, imageIds });
    return { ok: true as const, jobId: job.id, count: job.total };
  } catch (err) {
    if (err instanceof JobStartError) return { ok: false as const, error: err.message };
    throw err;
  }
};

export default function Backups() {
  const { images } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const busy = fetcher.state !== "idle";

  const restore = (ids: string[]) => {
    const fd = new FormData();
    ids.forEach((id) => fd.append("imageIds", id));
    fetcher.submit(fd, { method: "post" });
  };
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <s-page heading="Backups">
      <BrandHeader subtitle="Every original is stored before we change anything." />
      {fetcher.data?.ok && (
        <s-banner tone="success" heading="Restore started">
          <s-paragraph>
            Restoring {fetcher.data.count} image(s). Follow progress on the <s-link href="/app">Dashboard</s-link>.
          </s-paragraph>
        </s-banner>
      )}
      {fetcher.data && !fetcher.data.ok && (
        <s-banner tone="critical" heading="Could not start restore">
          <s-paragraph>{fetcher.data.error}</s-paragraph>
        </s-banner>
      )}

      <s-section heading="Optimized images you can restore">
        {images.length === 0 ? (
          <s-paragraph>
            Nothing to restore yet. Optimized images and their backed-up originals appear here.
          </s-paragraph>
        ) : (
          <s-stack direction="block" gap="base">
            <s-stack direction="inline" gap="base">
              <s-button
                disabled={selected.size === 0 || busy}
                onClick={() => restore([...selected])}
              >
                Restore selected ({selected.size})
              </s-button>
            </s-stack>
            <s-table>
              <s-table-header-row>
                <s-table-header>Select</s-table-header>
                <s-table-header>Image</s-table-header>
                <s-table-header>Product</s-table-header>
                <s-table-header format="numeric">Original</s-table-header>
                <s-table-header format="numeric">Optimized</s-table-header>
                <s-table-header>Action</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {images.map((img) => (
                  <s-table-row key={img.id}>
                    <s-table-cell>
                      <s-checkbox
                        accessibilityLabel={`Select ${img.productTitle}`}
                        checked={selected.has(img.id)}
                        onChange={(e) => toggle(img.id, e.currentTarget.checked)}
                      />
                    </s-table-cell>
                    <s-table-cell>
                      <s-thumbnail src={img.thumb} alt={img.productTitle} size="small" />
                    </s-table-cell>
                    <s-table-cell>
                      {img.productTitle}
                      <br />
                      <s-text color="subdued">{img.filename}</s-text>
                    </s-table-cell>
                    <s-table-cell>{formatBytes(img.originalBytes)}</s-table-cell>
                    <s-table-cell>
                      {formatBytes(img.optimizedBytes)} (-{percentSaved(img.originalBytes, img.optimizedBytes)}%)
                    </s-table-cell>
                    <s-table-cell>
                      <s-button variant="tertiary" disabled={busy} onClick={() => restore([img.id])}>
                        Revert
                      </s-button>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
