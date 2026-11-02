import { gql, type AdminClient } from "./graphql";

const PATH = "/webhooks/products";
const TOPICS = ["PRODUCTS_CREATE", "PRODUCTS_UPDATE"] as const;
const done = new Map<string, string>(); // shop -> app URL already ensured in this process

/**
 * Safety net: the products/* subscriptions are declared in shopify.app.toml,
 * but they only reach Shopify once the CLI pushes that config. Ensure a
 * shop-level subscription pointing at the current app URL (the dev tunnel
 * changes every run). Duplicate deliveries are harmless (auto-optimize dedupes).
 */
export async function ensureProductWebhooks(admin: AdminClient, shop: string, appUrl = process.env.SHOPIFY_APP_URL) {
  console.log(`[auto-optimize] ensure product webhooks: shop=${shop} appUrl=${appUrl ?? "(unset)"} alreadyDone=${done.get(shop) === appUrl}`);
  if (!appUrl || done.get(shop) === appUrl) return;
  const callbackUrl = `${appUrl.replace(/\/$/, "")}${PATH}`;
  const data = await gql<{
    webhookSubscriptions: { nodes: Array<{ id: string; topic: string; uri?: string | null }> };
  }>(admin, `query { webhookSubscriptions(first: 50, topics: [PRODUCTS_CREATE, PRODUCTS_UPDATE]) { nodes { id topic uri } } }`);
  const existing = data.webhookSubscriptions.nodes;
  for (const sub of existing) {
    if (sub.uri?.endsWith(PATH) && sub.uri !== callbackUrl) {
      await gql(admin, `mutation($id: ID!) { webhookSubscriptionDelete(id: $id) { userErrors { message } } }`, { id: sub.id });
    }
  }
  for (const topic of TOPICS) {
    if (existing.some((s) => s.topic === topic && s.uri === callbackUrl)) continue;
    const res = await gql<{ webhookSubscriptionCreate: { userErrors: Array<{ message: string }> } }>(
      admin,
      `mutation($topic: WebhookSubscriptionTopic!, $uri: String!) {
        webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) {
          userErrors { message }
        }
      }`,
      { topic, uri: callbackUrl },
    );
    const errs = res.webhookSubscriptionCreate.userErrors;
    console.log(`[auto-optimize] ensure ${topic} -> ${callbackUrl}: ${errs.length ? errs.map((e) => e.message).join("; ") : "ok"}`);
  }
  done.set(shop, appUrl);
}
