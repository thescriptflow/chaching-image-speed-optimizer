# Deploying ChaChing to Railway

- **Build:** `Dockerfile` (Node 22, Debian slim -> sharp + Prisma work). Config in `railway.json`.
- **Start:** `npm run docker-start` = `prisma generate && prisma migrate deploy && react-router-serve` (listens on `$PORT`).
- **Health check:** `GET /healthz` (200 when the DB answers).
- **Replicas:** exactly 1, App Sleeping OFF. Optimizer/AI-alt jobs run in-process; a redeploy marks running jobs failed (re-run them).
- **Volume:** mount at `/data`, set `BACKUP_LOCAL_DIR=/data/backups` (original images for Restore).

## Variables (app service)
| Name | Value / where from |
|---|---|
| DATABASE_URL | `${{Postgres.DATABASE_URL}}` (reference to the Railway Postgres service) |
| SHOPIFY_API_KEY | Production Partner app -> Client ID |
| SHOPIFY_API_SECRET | Production Partner app -> Client secret |
| SCOPES | `read_products,write_products,read_files,write_files` |
| SHOPIFY_APP_URL | `https://<your>.up.railway.app` (Settings -> Networking -> Generate Domain) |
| NODE_ENV | `production` |
| SHOPIFY_BILLING_TEST | `true` until launch, then `false` |
| BACKUP_LOCAL_DIR | `/data/backups` |
| GEMINI_API_KEY / OPENAI_API_KEY / PAGESPEED_API_KEY | optional |

## Shopify configs
- `shopify.app.toml` = DEV app (used by `npx shopify app dev`, tunnel URLs auto-updated).
- `shopify.app.production.toml` = PRODUCTION app (separate Partner app). After editing client_id/URLs:
  `npx shopify app deploy --config production`

## Local dev database
Add a second Postgres service in Railway named `Postgres-dev`, copy its `DATABASE_PUBLIC_URL` into `.env` as `DATABASE_URL=...`.

## Tests
DB tests need `TEST_DATABASE_URL` (any Postgres; each test file uses a throw-away schema). Without it they are skipped.
