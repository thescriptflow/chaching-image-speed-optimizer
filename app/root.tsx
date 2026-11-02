import { isRouteErrorResponse, useRouteError, Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";

export default function App() {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <link rel="preconnect" href="https://cdn.shopify.com/" />
        <link
          rel="stylesheet"
          href="https://cdn.shopify.com/static/fonts/inter/v4/styles.css"
        />
        <Meta />
        <Links />
      </head>
      <body>
        <Outlet />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText} ${typeof error.data === "string" ? error.data : ""}`
    : error instanceof Error
      ? `${error.message}\n\n${error.stack ?? ""}`
      : String(error);
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>Error</title>
        <Meta />
        <Links />
      </head>
      <body style={{ padding: 24, fontFamily: "sans-serif" }}>
        <h1 style={{ color: "#b00020" }}>Something went wrong</h1>
        <pre style={{ whiteSpace: "pre-wrap" }}>{message}</pre>
        <Scripts />
      </body>
    </html>
  );
}
