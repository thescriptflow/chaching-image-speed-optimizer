# ChaChing Image & Speed Optimizer

A public Shopify app for bulk image compression, JPG/PNG → WebP conversion, and image SEO (alt text + filename templates), with safe backups and one-click restore.

> Status: M0 scaffold. Built on the official [Shopify React Router app template](https://github.com/Shopify/shopify-app-template-react-router) (TypeScript, Polaris, Prisma). Product code, copy and assets are original.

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

## Getting started
Requires Node >= 22.12 and the [Shopify CLI](https://shopify.dev/docs/apps/tools/cli/getting-started).

```shell
npm install
npm run typecheck
npm run build
shopify app config link   # link to the Dev Dashboard app (needs Partner login + client ID)
npm run dev
```

## Secrets
Never commit secrets. `.env`, `.env.*`, `.shopify/` and local databases are git-ignored. Provide `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SCOPES`, and database URLs through environment variables or your host's secret manager.

## License
Template code is MIT-licensed by Shopify (see `LICENSE.md`).
