import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { startAutoOptimizeJob } from "../services/jobs.server";

// In-memory cooldown to prevent infinite webhook loops on the same product (60 seconds)
const recentlyProcessed = new Map<string, number>();
const COOLDOWN_MS = 60_000;

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    const { shop, topic, payload, admin } = await authenticate.webhook(request);

    const rawId =
      (payload as { admin_graphql_api_id?: string; id?: number })?.admin_graphql_api_id ??
      ((payload as { id?: number })?.id
        ? `gid://shopify/Product/${(payload as { id: number }).id}`
        : null);

    if (!admin || !rawId) {
      console.warn(`[auto-optimize] Skipped ${topic} for ${shop}: missing admin session or product ID`);
      return new Response("OK", { status: 200 });
    }

    // Prevent infinite loop when our own image update triggers another webhook
    const cacheKey = `${shop}:${rawId}`;
    const lastRun = recentlyProcessed.get(cacheKey) ?? 0;
    if (Date.now() - lastRun < COOLDOWN_MS) {
      console.log(`[auto-optimize] Cooldown active, skipping duplicate webhook for ${cacheKey}`);
      return new Response("OK", { status: 200 });
    }
    recentlyProcessed.set(cacheKey, Date.now());

    // Run background tasks safely without blocking the 200 OK response
    void startAutoOptimizeJob({ shop, admin, productId: rawId }).catch((err) =>
      console.error(`[auto-optimize] Job error ${topic} ${shop}:`, err),
    );

    void import("../services/speed-report.server")
      .then(({ reauditProducts }) => reauditProducts(shop, admin, [rawId]))
      .catch((err) => console.error(`[speed-report] Re-audit error ${shop}:`, err));

    return new Response("OK", { status: 200 });
  } catch (error) {
    // authenticate.webhook throws a Response (401/404) if HMAC validation fails
    if (error instanceof Response) {
      console.error(`[auto-optimize] Webhook auth failed with status ${error.status}`);
      return error;
    }
    console.error("[auto-optimize] Unexpected webhook error:", error);
    return new Response("Webhook Error", { status: 500 });
  }
};