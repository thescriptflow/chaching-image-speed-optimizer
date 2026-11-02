import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { isRouteErrorResponse, Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import { getSettings } from "../services/store.server";
import { ensureProductWebhooks } from "../services/shopify/webhook-fallback.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  try {
    const auto = (await getSettings(session.shop)).autoOptimize;
    console.log(`[chaching v3] app load ${session.shop}: autoOptimize=${auto} appUrl=${process.env.SHOPIFY_APP_URL ?? "(unset)"}`);
    if (auto) await ensureProductWebhooks(admin, session.shop);
  } catch (err) {
    console.warn("[auto-optimize] could not ensure product webhooks:", err);
  }

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">Dashboard</s-link>
        <s-link href="/app/optimize">Optimize</s-link>
        <s-link href="/app/backups">Backups</s-link>
        <s-link href="/app/settings">Settings</s-link>
        <s-link href="/app/speed">Speed report</s-link>
        <s-link href="/app/plans">Plans</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  const error = useRouteError();
  // Shopify auth responses (redirects/bounces) must be handled by boundary.error.
  if (error instanceof Response || (error as any)?.constructor?.name === "ErrorResponse" || isRouteErrorResponse(error)) {
    return boundary.error(error);
  }
  const message = error instanceof Error ? `${error.message}\n\n${error.stack ?? ""}` : JSON.stringify(error);
  return (
    <div style={{ padding: 24, fontFamily: "sans-serif" }}>
      <h1 style={{ color: "#b00020" }}>ChaChing Image & Speed Optimizer hit an error</h1>
      <p>Please send this message to support:</p>
      <pre style={{ whiteSpace: "pre-wrap", background: "#f6f6f7", padding: 12 }}>{message}</pre>
    </div>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
