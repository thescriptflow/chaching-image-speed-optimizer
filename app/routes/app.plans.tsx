import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { BrandHeader } from "../components/BrandHeader";
import { FREE_TIER_CREDITS } from "../lib/constants";
import { nextResetDate, PLANS } from "../lib/plans";
import { authenticate } from "../shopify.server";
import {
  confirmCreditPackPurchase,
  createCreditPackPurchase,
  isTestBilling,
  type ConfirmResult,
} from "../services/billing.server";
import { getCreditPools } from "../services/store.server";
import { describeError } from "../lib/errors";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const chargeId = new URL(request.url).searchParams.get("charge_id");
  let confirmation: ConfirmResult | null = null;
  if (chargeId) {
    try {
      confirmation = await confirmCreditPackPurchase({ admin, shop, chargeId });
    } catch (err) {
      console.error("[billing] confirm failed", err);
      confirmation = { status: "unknown-charge" };
    }
  }
  const [pools, purchases] = await Promise.all([
    getCreditPools(shop),
    db.purchase.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  return {
    pools,
    freeAllowance: FREE_TIER_CREDITS,
    resetsOn: nextResetDate(new Date()).toISOString().slice(0, 10),
    test: isTestBilling(),
    confirmation,
    purchases: purchases.map((p) => ({
      id: p.id, plan: p.plan, credits: p.credits, price: p.price, status: p.status, test: p.test,
      createdAt: p.createdAt.toISOString().slice(0, 10),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, redirect } = await authenticate.admin(request);
  const planId = String((await request.formData()).get("plan") ?? "");
  let url: string;
  try {
    url = await createCreditPackPurchase({ admin, shop: session.shop, planId });
  } catch (err) {
    if (err instanceof Response) throw err; // auth/bounce responses must reach Shopify's boundary
    console.error("[billing] purchase failed", err);
    return { error: describeError(err) };
  }
  // Outside the try: Shopify's redirect helper may throw a Response, which must not be caught.
  return redirect(url, { target: "_top" });
};

const planName = (id: string) => PLANS.find((p) => p.id === id)?.name ?? id;

export default function Plans() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const nav = useNavigation();
  const buying = nav.state !== "idle" ? String(nav.formData?.get("plan") ?? "") : "";
  const c = data.confirmation;

  return (
    <s-page heading="Plans">
      <BrandHeader subtitle={`${data.pools.total.toLocaleString("en-US")} credits left. 1 credit = 1 optimized image.`} />

      {c?.status === "credited" && (
        <s-banner tone="success" heading="Purchase complete">
          <s-paragraph>{c.credits.toLocaleString("en-US")} credits from the {planName(c.plan)} pack were added to your balance.</s-paragraph>
        </s-banner>
      )}
      {c?.status === "already-credited" && (
        <s-banner tone="info" heading="Already added">
          <s-paragraph>The credits for this {planName(c.plan)} purchase are already in your balance.</s-paragraph>
        </s-banner>
      )}
      {c?.status === "not-active" && (
        <s-banner tone="warning" heading="Purchase not completed">
          <s-paragraph>The charge is {c.chargeStatus.toLowerCase()}, so no credits were added.</s-paragraph>
        </s-banner>
      )}
      {c?.status === "unknown-charge" && (
        <s-banner tone="critical" heading="Could not verify the purchase">
          <s-paragraph>No credits were added. If you were charged, contact support.</s-paragraph>
        </s-banner>
      )}
      {actionData && "error" in actionData && (
        <s-banner tone="critical" heading="Could not start the purchase">
          <s-paragraph>{actionData.error}</s-paragraph>
        </s-banner>
      )}
      {data.test && (
        <s-banner tone="info" heading="Test mode">
          <s-paragraph>Purchases are test charges: nothing is billed.</s-paragraph>
        </s-banner>
      )}

      <s-section heading="Your balance">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Total credits</s-text>
            <s-heading>{data.pools.total.toLocaleString("en-US")}</s-heading>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Free this month</s-text>
            <s-heading>{data.pools.free} / {data.freeAllowance}</s-heading>
            <s-text color="subdued">Tops up to {data.freeAllowance} on {data.resetsOn}</s-text>
          </s-box>
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-text color="subdued">Purchased</s-text>
            <s-heading>{data.pools.paid.toLocaleString("en-US")}</s-heading>
            <s-text color="subdued">Never expire</s-text>
          </s-box>
        </s-grid>
      </s-section>

      <s-section heading="Credit packs">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))" gap="base">
          <s-box padding="base" borderWidth="base" borderRadius="base">
            <s-stack direction="block" gap="small-200">
              <s-heading>Free</s-heading>
              <s-text type="strong">$0</s-text>
              <s-text>{data.freeAllowance} images every month</s-text>
              <s-text color="subdued">Included automatically</s-text>
            </s-stack>
          </s-box>
          {PLANS.map((p) => (
            <s-box key={p.id} padding="base" borderWidth="base" borderRadius="base">
              <Form method="post">
                <input type="hidden" name="plan" value={p.id} />
                <s-stack direction="block" gap="small-200">
                  <s-heading>{p.name}</s-heading>
                  <s-text type="strong">${p.price} one-time</s-text>
                  <s-text>{p.credits.toLocaleString("en-US")} image credits</s-text>
                  <s-text color="subdued">No subscription. Credits never expire.</s-text>
                  <s-button type="submit" variant="primary" {...(buying === p.id ? { loading: true } : {})}>
                    Buy {p.name}
                  </s-button>
                </s-stack>
              </Form>
            </s-box>
          ))}
        </s-grid>
      </s-section>

      <s-section heading="Purchase history">
        {data.purchases.length === 0 ? (
          <s-paragraph>No purchases yet.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>Date</s-table-header>
              <s-table-header>Pack</s-table-header>
              <s-table-header>Credits</s-table-header>
              <s-table-header>Price</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.purchases.map((p) => (
                <s-table-row key={p.id}>
                  <s-table-cell>{p.createdAt}</s-table-cell>
                  <s-table-cell>{planName(p.plan)}</s-table-cell>
                  <s-table-cell>{p.credits.toLocaleString("en-US")}</s-table-cell>
                  <s-table-cell>${p.price}{p.test ? " (test)" : ""}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone={p.status === "ACTIVE" ? "success" : p.status === "PENDING" ? "info" : "warning"}>
                      {p.status === "ACTIVE" ? "Paid" : p.status.toLowerCase()}
                    </s-badge>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
