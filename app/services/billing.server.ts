// app/services/billing.server.ts
import db from "../db.server";
import { findPlan, PLANS } from "../lib/plans";
import { assertNoUserErrors, gql, type AdminClient, type UserError } from "./shopify/graphql";
import { grantPurchasedCredits } from "./store.server";

/** Test charges unless SHOPIFY_BILLING_TEST=false, or in production without the flag. */
export function isTestBilling(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.SHOPIFY_BILLING_TEST === "true") return true;
  if (env.SHOPIFY_BILLING_TEST === "false") return false;
  return env.NODE_ENV !== "production";
}

/** Embedded admin return URL where Shopify sends the merchant back after approval. */
export function billingReturnUrl(
  shop: string,
  returnPath = "/app/plans",
  appIdentifier = process.env.SHOPIFY_APP_HANDLE || process.env.SHOPIFY_API_KEY || "",
): string {
  const handle = shop.replace(/\.myshopify\.com$/, "");
  const normalizedPath = returnPath.startsWith("/") ? returnPath : `/${returnPath}`;
  return `https://admin.shopify.com/store/${handle}/apps/${appIdentifier}${normalizedPath}`;
}

export async function createCreditPackPurchase(args: {
  admin: AdminClient;
  shop: string;
  planId: string;
  returnPath?: string;
}) {
  const plan = findPlan(args.planId);
  if (!plan) throw new Error("Unknown plan");
  const test = isTestBilling();
  const data = await gql<{
    appPurchaseOneTimeCreate: {
      confirmationUrl: string | null;
      appPurchaseOneTime: { id: string; status: string } | null;
      userErrors: UserError[];
    };
  }>(
    args.admin,
    `mutation BuyCredits($name: String!, $price: MoneyInput!, $returnUrl: URL!, $test: Boolean) {
      appPurchaseOneTimeCreate(name: $name, price: $price, returnUrl: $returnUrl, test: $test) {
        confirmationUrl
        appPurchaseOneTime { id status }
        userErrors { field message }
      }
    }`,
    {
      name: `ChaChing ${plan.name}: ${plan.credits.toLocaleString("en-US")} image credits`,
      price: { amount: plan.price, currencyCode: "USD" },
      returnUrl: billingReturnUrl(args.shop, args.returnPath),
      test,
    },
  );
  const res = data.appPurchaseOneTimeCreate;
  assertNoUserErrors("appPurchaseOneTimeCreate", res.userErrors);
  if (!res.confirmationUrl || !res.appPurchaseOneTime) {
    throw new Error("Shopify did not return a confirmation URL");
  }
  await db.purchase.create({
    data: {
      shop: args.shop,
      chargeId: res.appPurchaseOneTime.id,
      plan: plan.id,
      credits: plan.credits,
      price: plan.price,
      status: res.appPurchaseOneTime.status,
      test,
    },
  });
  console.log(`[billing] ${args.shop} started ${plan.id} purchase ${res.appPurchaseOneTime.id} test=${test}`);
  return res.confirmationUrl;
}

/** Normalize the `charge_id` query param (numeric) or a GID to a GID. */
export function toChargeGid(chargeId: string): string {
  return chargeId.startsWith("gid://") ? chargeId : `gid://shopify/AppPurchaseOneTime/${chargeId}`;
}

export type ConfirmResult =
  | { status: "credited"; credits: number; plan: string }
  | { status: "already-credited"; plan: string }
  | { status: "not-active"; chargeStatus: string }
  | { status: "unknown-charge" };

/** Verify a returned charge with Shopify and credit it exactly once. */
export async function confirmCreditPackPurchase(args: {
  admin: AdminClient;
  shop: string;
  chargeId: string;
}): Promise<ConfirmResult> {
  const gid = toChargeGid(args.chargeId);
  const data = await gql<{ node: { id: string; status: string; name: string; test: boolean } | null }>(
    args.admin,
    `query Charge($id: ID!) { node(id: $id) { ... on AppPurchaseOneTime { id status name test } } }`,
    { id: gid },
  );
  const charge = data.node;
  if (!charge?.id) return { status: "unknown-charge" };
  return applyChargeStatus({ shop: args.shop, chargeId: charge.id, chargeStatus: charge.status });
}

/** DB half of the confirmation (unit tested). */
export async function applyChargeStatus(
  args: { shop: string; chargeId: string; chargeStatus: string },
  database = db,
): Promise<ConfirmResult> {
  const purchase = await database.purchase.findUnique({ where: { chargeId: args.chargeId } });
  if (!purchase || purchase.shop !== args.shop) return { status: "unknown-charge" };
  if (args.chargeStatus !== "ACTIVE") {
    await database.purchase.update({ where: { id: purchase.id }, data: { status: args.chargeStatus } });
    return { status: "not-active", chargeStatus: args.chargeStatus };
  }
  const added = await grantPurchasedCredits(
    { shop: args.shop, chargeId: args.chargeId, credits: purchase.credits },
    database,
  );
  if (added) {
    await database.purchase.update({
      where: { id: purchase.id },
      data: { status: "ACTIVE", activatedAt: new Date() },
    });
    console.log(`[billing] ${args.shop} credited ${purchase.credits} for ${args.chargeId}`);
    return { status: "credited", credits: purchase.credits, plan: purchase.plan };
  }
  return { status: "already-credited", plan: purchase.plan };
}

export { PLANS };