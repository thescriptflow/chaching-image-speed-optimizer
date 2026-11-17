// app/routes/app.tsx
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import {
  isRouteErrorResponse,
  Outlet,
  redirect,
  useLoaderData,
  useRouteError,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import { getSettings } from "../services/store.server";
import { ensureProductWebhooks } from "../services/shopify/webhook-fallback.server";
import db from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const isOnboardingRoute = url.pathname.startsWith("/app/onboarding");

  const settings = await getSettings(shop);

  // Check if merchant has an active paid purchase OR already completed onboarding
  const activePurchase = await db.purchase.findFirst({
    where: { shop, status: "ACTIVE" },
    select: { id: true },
  });

  const hasCompletedOnboarding = Boolean(
    (settings as any)?.hasCompletedOnboarding || activePurchase
  );

  // Redirect new/unpaid stores to onboarding
  if (!hasCompletedOnboarding && !isOnboardingRoute) {
    throw redirect(`/app/onboarding${url.search}`);
  }

  try {
    const auto = settings.autoOptimize;
    console.log(
      `[chaching v3] app load ${shop}: autoOptimize=${auto} appUrl=${process.env.SHOPIFY_APP_URL ?? "(unset)"}`
    );
    if (auto) await ensureProductWebhooks(admin, shop);
  } catch (err) {
    console.warn("[auto-optimize] could not ensure product webhooks:", err);
  }

  // eslint-disable-next-line no-undef
  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    hasCompletedOnboarding,
  };
};

export default function App() {
  const { apiKey, hasCompletedOnboarding } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey}>
      {hasCompletedOnboarding && (
        <s-app-nav>
          <s-link href="/app">Dashboard</s-link>
          <s-link href="/app/optimize">Optimize</s-link>
          <s-link href="/app/backups">Backups</s-link>
          <s-link href="/app/settings">Settings</s-link>
          <s-link href="/app/speed">Speed report</s-link>
          <s-link href="/app/plans">Plans</s-link>
        </s-app-nav>
      )}
      <Outlet />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  if (
    error instanceof Response ||
    (error as any)?.constructor?.name === "ErrorResponse" ||
    isRouteErrorResponse(error)
  ) {
    return boundary.error(error);
  }
  const message =
    error instanceof Error
      ? `${error.message}\n\n${error.stack ?? ""}`
      : JSON.stringify(error);
  return (
    <div style={{ padding: 24, fontFamily: "sans-serif" }}>
      <h1 style={{ color: "#b00020" }}>
        ChaChing Image Optimizer hit an error
      </h1>
      <p>Please send this message to support:</p>
      <pre
        style={{ whiteSpace: "pre-wrap", background: "#f6f6f7", padding: 12 }}
      >
        {message}
      </pre>
    </div>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};