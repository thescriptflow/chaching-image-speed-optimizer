import { PrismaClient } from "@prisma/client";

// Built-in Node 20.12+ / 22+ .env loader (no dotenv package required)
try {
  process.loadEnvFile();
} catch {
  // Ignore if .env is not present or env vars are already loaded
}

const prisma = new PrismaClient();

const SHOP = "livestoretest-zgf3adne.myshopify.com";

// Matches Scale tier in app/routes/app.onboarding.tsx
const PLAN_ID = "scale";
const PLAN_NAME = "Scale";
const PLAN_PRICE = 99;
const PLAN_CREDITS = 30000;

async function run() {
  try {
    // 1. Fetch offline sessions and validate token
    const sessions = await prisma.session.findMany({
      where: {
        shop: SHOP,
        isOnline: false,
      },
    });

    if (!sessions.length) {
      console.error(
        `❌ No offline session found for ${SHOP}. Open ChaChing Image Optimizer in Shopify Admin first to authenticate.`
      );
      return;
    }

    let validSession = null;
    let appInfoJson = null;

    for (const s of sessions) {
      if (!s.accessToken) continue;

      const checkRes = await fetch(`https://${SHOP}/admin/api/2025-01/graphql.json`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Access-Token": s.accessToken,
        },
        body: JSON.stringify({
          query: `#graphql
            query {
              currentAppInstallation {
                app {
                  handle
                  apiKey
                }
              }
            }
          `,
        }),
      });

      const json = await checkRes.json();
      if (!json.errors) {
        validSession = s;
        appInfoJson = json;
        break;
      } else {
        console.warn(`⚠️ Deleting stale/revoked session (${s.id})...`);
        await prisma.session.delete({ where: { id: s.id } }).catch(() => {});
      }
    }

    if (!validSession) {
      console.error(
        `❌ Stored offline tokens for ${SHOP} were expired or revoked.\n` +
        `👉 Open ChaChing Image Optimizer once in Shopify Admin (${SHOP}) to generate a fresh session, then run: node test.js`
      );
      return;
    }

    const shopSlug = SHOP.replace(".myshopify.com", "");
    const appInfo = appInfoJson.data?.currentAppInstallation?.app;
    const appIdentifier =
      process.env.SHOPIFY_APP_HANDLE ||
      process.env.SHOPIFY_API_KEY ||
      appInfo?.apiKey ||
      appInfo?.handle;

    // Matches returnUrl in app/routes/app.onboarding.tsx
    const returnUrl = `https://admin.shopify.com/store/${shopSlug}/apps/${appIdentifier}/app/onboarding?step=3&plan=${encodeURIComponent(
      PLAN_ID
    )}`;

    // 2. Create the One-Time Credit Pack Test Purchase
    console.log(
      `⏳ Creating one-time test charge for: ChaChing ${PLAN_NAME} (${PLAN_CREDITS.toLocaleString("en-US")} credits - $${PLAN_PRICE})...`
    );

    const createPurchaseMutation = `#graphql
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
    `;

    const variables = {
      name: `ChaChing ${PLAN_NAME} (${PLAN_CREDITS.toLocaleString("en-US")} credits)`,
      price: { amount: PLAN_PRICE, currencyCode: "USD" },
      returnUrl,
      test: true,
    };

    const res = await fetch(`https://${SHOP}/admin/api/2025-01/graphql.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": validSession.accessToken,
      },
      body: JSON.stringify({ query: createPurchaseMutation, variables }),
    });

    const json = await res.json();

    if (json.errors) {
      console.error("❌ Shopify GraphQL Mutation Error:", JSON.stringify(json.errors, null, 2));
      return;
    }

    const result = json.data?.appPurchaseOneTimeCreate;
    if (result?.userErrors?.length > 0) {
      console.error("❌ Shopify Billing UserError:", JSON.stringify(result.userErrors, null, 2));
      return;
    }

    const confirmationUrl = result?.confirmationUrl;
    const purchaseId = result?.appPurchaseOneTime?.id;

    if (!confirmationUrl || !purchaseId) {
      console.error("❌ Unexpected Shopify Response:", JSON.stringify(json, null, 2));
      return;
    }

    // 3. Stage PENDING purchase in db.purchase so confirmCreditPackPurchase credits it on redirect
    await prisma.purchase.create({
      data: {
        shop: SHOP,
        chargeId: purchaseId,
        plan: PLAN_ID,
        credits: PLAN_CREDITS,
        price: PLAN_PRICE,
        status: "PENDING",
        test: true,
      },
    });

    console.log(`\n✅ Test credit pack staged in DB (status: PENDING)!`);
    console.log(`🔗 Purchase ID: ${purchaseId}`);
    console.log(
      `\n👉 Open this URL in your browser to approve the test charge and credit ${PLAN_CREDITS.toLocaleString("en-US")} credits:\n`
    );
    console.log(confirmationUrl);
  } catch (err) {
    console.error("Error executing script:", err);
  } finally {
    await prisma.$disconnect();
  }
}

run();