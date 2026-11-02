import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { startAutoOptimizeJob } from "../services/jobs.server";

/** products/create + products/update: queue auto-optimization, answer 200 right away. */
export const action = async ({ request }: ActionFunctionArgs) => {
  console.log(`[auto-optimize] webhook HTTP hit: ${request.headers.get("x-shopify-topic") ?? "?"} shop=${request.headers.get("x-shopify-shop-domain") ?? "?"}`);
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  const id = (payload as { admin_graphql_api_id?: string; id?: number })?.admin_graphql_api_id
    ?? ((payload as { id?: number })?.id ? `gid://shopify/Product/${(payload as { id: number }).id}` : null);
  console.log(`[auto-optimize] webhook received: ${topic} shop=${shop} product=${id ?? "?"} session=${admin ? "yes" : "NO (reinstall/open the app once)"}`);
  if (admin && id) {
    void startAutoOptimizeJob({ shop, admin, productId: id }).catch((err) =>
      console.error(`[auto-optimize] ${topic} ${shop}:`, err),
    );
    // Refresh this product's rows in the latest audit (and the health score).
    void import("../services/speed-report.server")
      .then(({ reauditProducts }) => reauditProducts(shop, admin, [id]))
      .catch((err) => console.error(`[speed-report] webhook re-audit ${shop}:`, err));
  }
  return new Response();
};
