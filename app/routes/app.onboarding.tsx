// app/routes/app.onboarding.tsx
import { useState, useEffect } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
  useNavigate,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { BrandHeader } from "../components/BrandHeader";
import { PLANS } from "../lib/plans";
import {
  confirmCreditPackPurchase,
  isTestBilling,
  type ConfirmResult,
} from "../services/billing.server";
import { describeError } from "../lib/errors";

// Paid-only onboarding tiers ($19, $49, $99) — no Free tier shown
const ONBOARDING_PAID_PLANS = [
  {
    id: PLANS[0]?.id ?? "starter",
    name: "Starter",
    price: 19,
    credits: PLANS[0]?.credits ?? 2500,
    tagline: "Essential image compression & WebP conversion for growing catalogs",
    features: [
      `${(PLANS[0]?.credits ?? 2500).toLocaleString("en-US")} image optimization credits`,
      "Lossless & smart-lossy WebP/AVIF compression",
      "SEO alt-text & filename optimization",
      "30-day original image backup & 1-click restore",
    ],
  },
  {
    id: PLANS[1]?.id ?? "growth",
    name: "Growth",
    price: 49,
    credits: PLANS[1]?.credits ?? 10000,
    popular: true,
    tagline: "Automated optimization for active stores & new product launches",
    features: [
      `${(PLANS[1]?.credits ?? 10000).toLocaleString("en-US")} image optimization credits`,
      "Everything in Starter",
      "Auto-optimize newly uploaded product images",
      "Bulk collection & catalog-wide batching",
      "Priority processing queue",
    ],
  },
  {
    id: PLANS[2]?.id ?? "scale",
    name: "Scale",
    price: 99,
    credits: PLANS[2]?.credits ?? 30000,
    tagline: "High-volume throughput for large catalogs & agencies",
    features: [
      `${(PLANS[2]?.credits ?? 30000).toLocaleString("en-US")} image optimization credits`,
      "Everything in Growth",
      "Unlimited store speed audits & Core Web Vitals tracking",
      "Full-catalog instant bulk optimization",
      "Dedicated 24/7 priority support",
    ],
  },
];

interface ProductSummary {
  id: string;
  title: string;
  handle: string;
  imageCount: number;
  featuredImage: string | null;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const chargeId = url.searchParams.get("charge_id");
  const stepParam = parseInt(url.searchParams.get("step") || "0", 10);

  let confirmation: ConfirmResult | null = null;
  if (chargeId) {
    try {
      confirmation = await confirmCreditPackPurchase({ admin, shop, chargeId });
    } catch (err) {
      console.error("[onboarding billing] confirm failed", err);
      confirmation = { status: "unknown-charge" };
    }
  }

  // Check if shop has an active paid purchase
  const activePurchase = await db.purchase.findFirst({
    where: { shop, status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
  });

  // Fetch store products for Step 3 product selection
  let products: ProductSummary[] = [];
  try {
    const prodRes = await admin.graphql(`
      #graphql
      query OnboardingProducts {
        products(first: 25, sortKey: UPDATED_AT, reverse: true) {
          nodes {
            id
            title
            handle
            mediaCount {
              count
            }
            featuredMedia {
              preview {
                image {
                  url
                }
              }
            }
          }
        }
      }
    `);
    const prodJson = await prodRes.json();
    const nodes = prodJson.data?.products?.nodes ?? [];
    products = nodes.map((p: any) => ({
      id: p.id,
      title: p.title,
      handle: p.handle,
      imageCount: p.mediaCount?.count ?? 0,
      featuredImage: p.featuredMedia?.preview?.image?.url ?? null,
    }));
  } catch (err) {
    console.warn("[onboarding] failed to fetch products:", err);
  }

  const hasPaidPlan =
    Boolean(activePurchase) ||
    confirmation?.status === "credited" ||
    confirmation?.status === "already-credited";

  // Advance automatically to Step 3 once paid plan is confirmed
  let initialStep = 1;
  if (hasPaidPlan) {
    initialStep = 3;
  } else if (stepParam === 2 || chargeId) {
    initialStep = 2;
  }

  return {
    shop,
    shopName: shop.replace(".myshopify.com", ""),
    initialStep,
    hasPaidPlan,
    activePlanName: activePurchase?.plan ?? null,
    test: isTestBilling(),
    confirmation,
    products,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, redirect } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "SELECT_PLAN");

  // STEP 2: PURCHASE PAID PLAN ($19 / $49 / $99) & RETURN TO STEP 3
  if (intent === "SELECT_PLAN") {
    const planId = String(formData.get("plan") ?? "");
    const selectedPlan = ONBOARDING_PAID_PLANS.find((p) => p.id === planId);

    if (!selectedPlan) {
      return { error: "Please select a valid paid plan ($19, $49, or $99)." };
    }

    const shopSlug = shop.replace(".myshopify.com", "");
    const appHandle =
      process.env.SHOPIFY_APP_HANDLE || process.env.SHOPIFY_API_KEY;
    const returnUrl = `https://admin.shopify.com/store/${shopSlug}/apps/${appHandle}/app/onboarding?step=3&plan=${encodeURIComponent(
      selectedPlan.id
    )}`;

    let confirmationUrl: string;
    try {
      const test = isTestBilling();
      const response = await admin.graphql(
        `#graphql
        mutation AppPurchaseOneTimeCreate(
          $name: String!,
          $price: MoneyInput!,
          $returnUrl: URL!,
          $test: Boolean
        ) {
          appPurchaseOneTimeCreate(
            name: $name,
            price: $price,
            returnUrl: $returnUrl,
            test: $test
          ) {
            userErrors { field message }
            appPurchaseOneTime { id status }
            confirmationUrl
          }
        }
        `,
        {
          variables: {
            name: `ChaChing ${selectedPlan.name} (${selectedPlan.credits.toLocaleString("en-US")} credits)`,
            price: { amount: selectedPlan.price, currencyCode: "USD" },
            returnUrl,
            test,
          },
        }
      );

      const json = await response.json();
      const result = json.data?.appPurchaseOneTimeCreate;

      if (result?.userErrors?.length > 0) {
        return { error: result.userErrors[0].message };
      }

      if (!result?.confirmationUrl || !result?.appPurchaseOneTime?.id) {
        return { error: "Failed to initiate Shopify billing." };
      }

      // Record pending purchase so confirmCreditPackPurchase credits it on returnUrl
      await db.purchase.create({
        data: {
          shop,
          chargeId: result.appPurchaseOneTime.id,
          plan: selectedPlan.id,
          credits: selectedPlan.credits,
          price: selectedPlan.price,
          status: "PENDING",
          test,
        },
      });

      confirmationUrl = result.confirmationUrl;
    } catch (err) {
      if (err instanceof Response) throw err;
      console.error("[onboarding billing] purchase failed", err);
      return { error: describeError(err) };
    }

    return redirect(confirmationUrl, { target: "_top" });
  }

  // STEP 3: SAVE SELECTED PRODUCTS & LAUNCH OPTIMIZER
  if (intent === "COMPLETE_ONBOARDING") {
    const mode = String(formData.get("mode") ?? "selected");
    const productIds = formData.getAll("productIds").map(String);

    // Mark onboarding completed if your StoreSettings table tracks it
    try {
      await (db as any).storeSettings?.updateMany({
        where: { shop },
        data: { hasCompletedOnboarding: true },
      });
    } catch {
      // Safe fallback if StoreSettings doesn't have hasCompletedOnboarding column
    }

    const params = new URLSearchParams();
    if (mode === "all") {
      params.set("scope", "all");
    } else if (productIds.length > 0) {
      params.set("productIds", productIds.join(","));
    }

    const qs = params.toString();
    return redirect(qs ? `/app/optimize?${qs}` : "/app/optimize");
  }

  return null;
};

export default function Onboarding() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const nav = useNavigation();
  const navigate = useNavigate();

  const [step, setStep] = useState<number>(data.initialStep);
  const [selectedProducts, setSelectedProducts] = useState<string[]>(() =>
    data.products.slice(0, 5).map((p) => p.id)
  );
  const [optimizeAll, setOptimizeAll] = useState<boolean>(false);

  useEffect(() => {
    setStep(data.initialStep);
  }, [data.initialStep]);

  const buyingPlanId =
    nav.state !== "idle" && nav.formData?.get("intent") === "SELECT_PLAN"
      ? String(nav.formData?.get("plan") ?? "")
      : "";
  const isFinishing =
    nav.state !== "idle" &&
    nav.formData?.get("intent") === "COMPLETE_ONBOARDING";

  const toggleProduct = (id: string) => {
    setSelectedProducts((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const c = data.confirmation;

  return (
    <s-page heading="Welcome to ChaChing Image Optimizer">
      <BrandHeader
        subtitle={`Step ${step} of 3 • ${
          step === 1
            ? "Welcome & Overview"
            : step === 2
            ? "Select Your Paid Plan"
            : "Select Products to Optimize"
        }`}
      />

      {/* Step Progress Indicator */}
      <s-section>
        <s-grid gridTemplateColumns="repeat(3, 1fr)" gap="base">
          <s-box
            padding="base"
            borderWidth="base"
            borderRadius="base"
            background={step === 1 ? "subdued" : undefined}
          >
            <s-stack direction="block" gap="small-100">
              <s-badge tone={step >= 1 ? "success" : "neutral"}>
                {step > 1 ? "✓ Step 1" : "Step 1"}
              </s-badge>
              <s-text type="strong">Welcome</s-text>
            </s-stack>
          </s-box>

          <s-box
            padding="base"
            borderWidth="base"
            borderRadius="base"
            background={step === 2 ? "subdued" : undefined}
          >
            <s-stack direction="block" gap="small-100">
              <s-badge
                tone={
                  step > 2 ? "success" : step === 2 ? "info" : "neutral"
                }
              >
                {step > 2 ? "✓ Step 2" : "Step 2"}
              </s-badge>
              <s-text type="strong">Select Paid Plan</s-text>
            </s-stack>
          </s-box>

          <s-box
            padding="base"
            borderWidth="base"
            borderRadius="base"
            background={step === 3 ? "subdued" : undefined}
          >
            <s-stack direction="block" gap="small-100">
              <s-badge tone={step === 3 ? "info" : "neutral"}>Step 3</s-badge>
              <s-text type="strong">Select Products to Optimize</s-text>
            </s-stack>
          </s-box>
        </s-grid>
      </s-section>

      {c?.status === "not-active" && (
        <s-banner tone="warning" heading="Plan activation not completed">
          <s-paragraph>
            The charge status is {c.chargeStatus.toLowerCase()}. Please choose a
            paid plan below to unlock image optimization.
          </s-paragraph>
        </s-banner>
      )}
      {c?.status === "unknown-charge" && (
        <s-banner tone="critical" heading="Could not verify purchase">
          <s-paragraph>
            Please select a plan below or contact support if you were already
            billed.
          </s-paragraph>
        </s-banner>
      )}
      {actionData && "error" in actionData && (
        <s-banner tone="critical" heading="Action failed">
          <s-paragraph>{actionData.error}</s-paragraph>
        </s-banner>
      )}
      {data.test && (
        <s-banner tone="info" heading="Test mode active">
          <s-paragraph>
            Charges are in test mode—nothing will be billed to your store.
          </s-paragraph>
        </s-banner>
      )}

      {/* ================================================================= */}
      {/* STEP 1: WELCOME                                                   */}
      {/* ================================================================= */}
      {step === 1 && (
        <s-section heading={`Welcome, ${data.shopName}!`}>
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Speed up your storefront, boost Core Web Vitals, and improve SEO
              rankings by automatically compressing product images without losing
              visual quality.
            </s-paragraph>

            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(220px, 1fr))"
              gap="base"
            >
              <s-box padding="base" borderWidth="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-heading>1. Lossless &amp; Smart Compression</s-heading>
                  <s-text color="subdued">
                    Shrink heavy PNG and JPEG files by up to 70% while keeping
                    product photography razor-sharp.
                  </s-text>
                </s-stack>
              </s-box>

              <s-box padding="base" borderWidth="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-heading>2. Safe Cloud Backups</s-heading>
                  <s-text color="subdued">
                    Every original image is backed up automatically so you can
                    revert any product in one click.
                  </s-text>
                </s-stack>
              </s-box>

              <s-box padding="base" borderWidth="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-heading>3. Automatic New-Product Sync</s-heading>
                  <s-text color="subdued">
                    Newly added products are optimized automatically in the
                    background with zero manual work.
                  </s-text>
                </s-stack>
              </s-box>
            </s-grid>

            <s-stack direction="inline" gap="base">
              <s-button variant="primary" onClick={() => setStep(2)}>
                Continue to Plan Selection →
              </s-button>
            </s-stack>
          </s-stack>
        </s-section>
      )}

      {/* ================================================================= */}
      {/* STEP 2: SELECT PAID PLAN ($19 / $49 / $99 ONLY)                   */}
      {/* ================================================================= */}
      {step === 2 && (
        <s-section heading="Choose a Paid Plan to Continue">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Select an image optimization package below. Credits never expire
              and work across your entire product catalog.
            </s-paragraph>

            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(260px, 1fr))"
              gap="base"
            >
              {ONBOARDING_PAID_PLANS.map((plan) => (
                <s-box
                  key={plan.id}
                  padding="base"
                  borderWidth="base"
                  borderRadius="base"
                >
                  <Form method="post">
                    <input type="hidden" name="intent" value="SELECT_PLAN" />
                    <input type="hidden" name="plan" value={plan.id} />

                    <s-stack direction="block" gap="small-200">
                      <s-stack direction="inline" gap="small-200">
                        <s-heading>{plan.name}</s-heading>
                        {plan.popular && (
                          <s-badge tone="success">Most Popular</s-badge>
                        )}
                      </s-stack>

                      <s-text type="strong">${plan.price} USD</s-text>
                      <s-text color="subdued">{plan.tagline}</s-text>

                      <s-divider />

                      {plan.features.map((feat, i) => (
                        <s-text key={i}>✓ {feat}</s-text>
                      ))}

                      <s-button
                        type="submit"
                        variant="primary"
                        {...(buyingPlanId === plan.id ? { loading: true } : {})}
                        {...(buyingPlanId && buyingPlanId !== plan.id
                          ? { disabled: true }
                          : {})}
                      >
                        Select {plan.name} (${plan.price})
                      </s-button>
                    </s-stack>
                  </Form>
                </s-box>
              ))}
            </s-grid>

            <s-button variant="tertiary" onClick={() => setStep(1)}>
              ← Back to Welcome
            </s-button>
          </s-stack>
        </s-section>
      )}

      {/* ================================================================= */}
      {/* STEP 3: SELECT PRODUCTS TO OPTIMIZE                               */}
      {/* ================================================================= */}
      {step === 3 && data.hasPaidPlan && (
        <s-section heading="Select Products to Optimize">
          <Form method="post">
            <input type="hidden" name="intent" value="COMPLETE_ONBOARDING" />
            <input
              type="hidden"
              name="mode"
              value={optimizeAll ? "all" : "selected"}
            />
            {!optimizeAll &&
              selectedProducts.map((id) => (
                <input key={id} type="hidden" name="productIds" value={id} />
              ))}

            <s-stack direction="block" gap="base">
              <s-banner tone="success" heading="Plan activated!">
                <s-paragraph>
                  Choose whether to optimize your entire catalog or select
                  specific products to optimize first.
                </s-paragraph>
              </s-banner>

              <s-stack direction="inline" gap="base">
                <s-button
                  type="button"
                  variant={!optimizeAll ? "primary" : "secondary"}
                  onClick={() => setOptimizeAll(false)}
                >
                  Select Specific Products ({selectedProducts.length})
                </s-button>
                <s-button
                  type="button"
                  variant={optimizeAll ? "primary" : "secondary"}
                  onClick={() => setOptimizeAll(true)}
                >
                  Optimize Entire Catalog
                </s-button>
              </s-stack>

              {!optimizeAll && (
                <>
                  {data.products.length === 0 ? (
                    <s-paragraph>
                      No products found in your store yet. You can continue to
                      the optimizer and add products anytime.
                    </s-paragraph>
                  ) : (
                    <s-table>
                      <s-table-header-row>
                        <s-table-header>Select</s-table-header>
                        <s-table-header>Product</s-table-header>
                        <s-table-header>Images</s-table-header>
                      </s-table-header-row>
                      <s-table-body>
                        {data.products.map((prod) => {
                          const checked = selectedProducts.includes(prod.id);
                          return (
                            <s-table-row key={prod.id}>
                              <s-table-cell>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleProduct(prod.id)}
                                  style={{
                                    width: "16px",
                                    height: "16px",
                                    cursor: "pointer",
                                  }}
                                />
                              </s-table-cell>
                              <s-table-cell>
                                <s-stack direction="inline" gap="small-200">
                                  {prod.featuredImage && (
                                    <img
                                      src={prod.featuredImage}
                                      alt={prod.title}
                                      style={{
                                        width: "36px",
                                        height: "36px",
                                        objectFit: "cover",
                                        borderRadius: "6px",
                                      }}
                                    />
                                  )}
                                  <s-text type="strong">{prod.title}</s-text>
                                </s-stack>
                              </s-table-cell>
                              <s-table-cell>
                                <s-badge tone="info">
                                  {prod.imageCount}{" "}
                                  {prod.imageCount === 1 ? "image" : "images"}
                                </s-badge>
                              </s-table-cell>
                            </s-table-row>
                          );
                        })}
                      </s-table-body>
                    </s-table>
                  )}
                </>
              )}

              <s-stack direction="inline" gap="base">
                <s-button
                  type="submit"
                  variant="primary"
                  {...(isFinishing ? { loading: true } : {})}
                >
                  {optimizeAll
                    ? "Optimize All Products →"
                    : `Optimize Selected (${selectedProducts.length}) →`}
                </s-button>
                <s-button
                  type="button"
                  variant="tertiary"
                  onClick={() => navigate("/app")}
                >
                  Skip to Dashboard
                </s-button>
              </s-stack>
            </s-stack>
          </Form>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) =>
  boundary.headers(headersArgs);