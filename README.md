# ChaChing Image & Speed Optimizer

> App Store listing names are limited to 30 characters; "ChaChing Image & Speed Optimizer" is 32, so use a shorter listing name (e.g. "ChaChing Image & Speed") when submitting.

A public Shopify app for bulk image compression, JPG/PNG → WebP conversion, and image SEO (alt text + filename templates), with safe backups and one-click restore.

> Status: MVP (M1-M3): scan, optimize, backup/restore, templates. Built on the official [Shopify React Router app template](https://github.com/Shopify/shopify-app-template-react-router) (TypeScript, Polaris, Prisma). Product code, copy and assets are original.

## Feature plan (summary)
**MVP**
- Bulk compress and convert product images to WebP with a quality slider and before/after preview
- Bulk alt text templates (`{product_title}`, `{vendor}`, `{type}`, `{shop_name}`, `{variant}`) with preview
- Bulk filename templates with SEO slugify
- Dashboard: image counts, space saved, credits left, job progress
- Background auto-optimize for new/updated products
- Backups + one-click restore; "test on 1 product" mode
- Credits/usage metering with a free tier (Billing API)

**Later:** lazy-loading theme app embed, speed/SEO report, AVIF output, collection/blog images, exclusion rules, i18n (EN, FR, PT, ES, DE, AR, UR).

See [`docs/PLAN.md`](docs/PLAN.md) for the full plan, architecture, pricing and roadmap.

## Brand
Primary teal `#0F766E`, accent lime `#A3E635`, ink navy `#0B1F33`. The name is set in `package.json` (`displayName`) and `shopify.app.toml` (`name`, once linked).

## What works now
- **Scan**: lists product images with cursor pagination (`app/services/shopify/products.server.ts`), plus a bulk-operation helper for large catalogs.
- **Optimize**: sharp converts JPG/PNG to WebP at a chosen quality (or lossless), skipping WebP, animated, tiny, unreadable and "no savings" images.
- **Safe replace**: the original is backed up and checksum-verified first. The new file is uploaded with a staged upload, checked (READY, size, dimensions), attached to the product in the old image's position and variants, and verified. Only then is the old image *detached* (never deleted). Any failure rolls the product back.
- **Backups / restore**: `BackupDriver` interface with a local-filesystem driver; an S3/R2 driver is the planned next implementation. Per-image revert on the Backups page.
- **Templates**: `{product_title}`, `{vendor}`, `{product_type}`, `{index}` for alt text and filenames, with live preview in Settings and a before/after preview on the Optimize page.
- **Test on 1 product** mode, credits (free tier of 100, 1 per optimized image, refunded on restore).
- **Compliance**: `app/uninstalled`, `shop/redact`, `customers/data_request`, `customers/redact` handlers (HMAC verified by `authenticate.webhook`). Uninstall and shop redact erase all shop data and backups.

Scopes: `read_products, write_products, read_files, write_files`.

## Getting started
Requires Node >= 22.12 and the [Shopify CLI](https://shopify.dev/docs/apps/tools/cli/getting-started).

```shell
npm install
npm run setup          # prisma generate + migrate deploy (SQLite dev database)
npm run typecheck
npm run lint
npm test               # vitest unit + SQLite integration tests
npm run build
```

Run against a development store (needs an interactive Shopify CLI login):

```shell
shopify auth login                 # once
shopify app config link            # pick the app; client_id is already set in shopify.app.toml
npm run dev                        # starts the app and tunnel, installs on your dev store
```

Environment (all optional in dev; the CLI injects the Shopify values):

| Variable | Purpose | Default |
| --- | --- | --- |
| `BACKUP_DRIVER` | `local` (S3/R2 not implemented yet) | `local` |
| `BACKUP_LOCAL_DIR` | Where originals are stored | `./.backups` |

## Project layout
- `app/lib/` pure, client-safe code: templates, settings validation, formatting, constants
- `app/services/image-processing.server.ts` sharp pipeline
- `app/services/shopify/` GraphQL client wrapper, product listing, media gateway, safe swap
- `app/services/backup/` storage drivers and verified backup/restore
- `app/services/optimizer.server.ts` optimize/restore pipeline; `job-runner.server.ts` sequential job runner
- `app/services/store.server.ts` Prisma persistence (SQLite dev, Postgres-ready schema)
- `app/routes/` Polaris web-component pages (`app._index`, `app.optimize`, `app.backups`, `app.settings`) and webhooks

## Known limitations (next steps)
- Jobs run in-process in the background. Replace with a durable queue (pg-boss or BullMQ) before production.
- Local backup driver is single-node only; add the S3/R2 driver for hosted deployments.
- Auto-optimize on product create/update is a settings placeholder (needs `products/create|update` webhooks with a loop guard).
- Billing API (credit packs) is not wired; credits are a ledger with a free-tier grant.
- Not yet exercised against a live store: needs a Shopify CLI login (`npm run dev`).

## Secrets
Never commit secrets. `.env`, `.env.*`, `.shopify/`, `.backups/` and local databases are git-ignored. Provide `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SCOPES`, and database URLs through environment variables or your host's secret manager. Do not add files under `.github/workflows` without a token that has the `workflow` scope.

## License
Template code is MIT-licensed by Shopify (see `LICENSE.md`).
