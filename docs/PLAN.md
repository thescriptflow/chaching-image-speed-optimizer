> App name: **ChaChing Image & Speed Optimizer** (final working name; earlier candidates listed in section 6 are superseded).

# Plan: WebP Image Optimizer + Speed SEO style Shopify app (original product)
Reference: https://apps.shopify.com/webp-image (dev: Hessyo, launched Apr 2025, "Built for Shopify", 4.7 stars / 15 reviews, free plan). Original code, copy, design and assets only.

## 1. Features
**MVP**
- Bulk compress product images, with a before/after size preview and a quality slider (lossy/lossless)
- Convert JPG/PNG to WebP in bulk; pick products, collections or all
- Bulk alt text with templates and variables ({product_title}, {vendor}, {type}, {shop_name}, {variant})
- Bulk filename rename with templates, with an SEO-friendly slugify step
- Dashboard: image counts, space saved, credits left, job progress
- Background processing: "set and forget" auto-optimize for new or updated products
- Backups and one-click restore of the original (the reference app is criticised for lacking this)
- Credits/usage metering, with a free tier
**Later**
- Lazy loading via theme app extension (app embed toggle); fetchpriority and preload for the hero image
- Speed/SEO report: image weight, missing alt text, oversized images, estimated PageSpeed/Core Web Vitals gain
- Collection, blog and page images; theme assets; metafields
- AVIF output; resize/max-dimension rules; exclusion rules (tags, collections)
- Scheduled scans, email summaries, multi-language alt text (AI-assisted, optional)
- Image sitemap helper, JSON-LD checks, competitor-style "Speed score" badge
- Multi-store/agency dashboard; CSV export; in-app chat support

## 2. Reference pricing (listing)
- Free: 100 images/month, alt text, filename optimization, bulk WebP conversion
- Basic: $20 one-time, 1,000 image credits, then $0.02/extra image
- Medium: $50 one-time, 10,000 credits, then $0.005/extra image
- Top tier: $200 one-time, 100,000 credits, then $0.002/extra image
- All tiers have the same features, and only the credit volume differs. Billed in USD.
- Suggested for us: Free (50-100 images) plus credit packs (Billing API one-time purchases) and an optional monthly subscription (unlimited auto-optimize). Watch margin, because processing and storage costs recur.

## 3. Review complaints and opportunities (15 reviews; 13 five-star, 1 four-star, 1 two-star)
- Bulk run removed product images, which then vanished from the storefront (2026-02 review) -> safe media replace, a verify step, rollback, "test on 1 product" mode
- "Doesn't go back to the original; some photos look bad" (Brazil, 2025) -> backups, restore, quality preview, per-image revert
- Users want more free features; the credit model is confusing -> clear free tier, simple pricing
- English-only UI while many reviewers are French/Portuguese -> i18n (EN, FR, PT, ES, DE, AR, UR) from day one
- Praise to keep: simple UI, fast background runs, template-based alt/filename cleanup, "no visible quality loss"

## 4. Architecture
- Shopify CLI + official React Router app template (TypeScript), Polaris web components (App Bridge embedded), session token auth, managed installation (scopes in shopify.app.toml)
- Admin GraphQL API (pin the latest stable version, 2026-10, upgrade quarterly). Bulk operations (bulkOperationRunQuery) for the catalog scan
- Image replace flow: `stagedUploadsCreate` -> upload -> `productUpdateMedia`/`productCreateMedia` (or `fileUpdate` for Files) -> verify -> delete or archive the old media. Backups go to app-owned S3-compatible storage (Cloudflare R2), with a retention policy
- Processing: worker service with a queue (BullMQ + Redis, or Postgres-based pg-boss); sharp/libvips for WebP/AVIF; concurrency limits; GraphQL cost-based throttling and retries; idempotent jobs
- Webhooks (app-specific, in shopify.app.toml): app/uninstalled, app/scopes_update, products/create, products/update (auto-optimize, with a loop guard so our own updates don't retrigger), plus mandatory compliance topics customers/data_request, customers/redact, shop/redact (HMAC check, 401 on invalid, 200 on valid, act within 30 days; the app stores almost no customer data, but the endpoints are still mandatory)
- Scopes (minimum): read_products, write_products, read_files, write_files; read_themes only if the speed audit needs it. Theme app extension needs no theme write scope. Request only what is used
- Theme app extension: app embed block for lazy loading (loading="lazy", decoding="async", fetchpriority) and a speed snippet; no theme code edits
- Billing: Billing API (appPurchaseOneTimeCreate for credit packs, appSubscriptionCreate for monthly), usage tracking in DB, test charges in dev
- DB: PostgreSQL (Prisma) for shops, sessions, jobs, image records, backups, credits, billing
- Hosting: Fly.io or Render/Railway for the web and worker, Neon/Supabase Postgres, Upstash/managed Redis, Cloudflare R2. Docker; Sentry and logs
- Note: Shopify's CDN already serves WebP/AVIF automatically to supporting browsers, so our value is smaller source files, SEO metadata, lazy loading and reports. Present this honestly in the listing to avoid review friction
- App Store review: mandatory compliance webhooks, session-token auth, OAuth/install flow without manual shop entry, GDPR-ready privacy policy, support email, a working dev-store demo with a screencast, listing with original assets (icon 1200x1200, 3-6 screenshots), accurate pricing, no unnecessary scopes, "Built for Shopify" needs performance (Web Vitals) plus polaris/embedded standards (later goal), no admin-UI instructions that conflict with Shopify UX, an onboarding/empty state, uninstall cleanup

## 5. Roadmap
- M0 (days 1-2): Partner account, dev store, GitHub repo, CLI scaffold, CI, brand and name decided
- M1 (week 1): Auth/install, DB, Polaris dashboard shell, product/image listing via GraphQL
- M2 (weeks 2-3): Compression/WebP pipeline (sharp), staged-upload replace, backups/restore, job queue and progress UI
- M3 (week 4): Alt text and filename templates (preview before apply), bulk selection and filters
- M4 (week 5): Auto-optimize webhooks, usage credits, Billing API plans, free-tier limits
- M5 (week 6): Theme app extension for lazy loading, speed/SEO report, i18n
- M6 (week 7): Compliance webhooks, privacy policy, load tests with 10k+ images, error handling, safety tests on many stores and themes
- M7 (week 8): Listing assets, screencast, submit for review; fix feedback; beta with 5-10 merchants
- M8: Launch, review requests, analytics, then "Built for Shopify" and later features

## 6. Name candidates and brand
Names (check App Store/trademark/domain availability): PixelLite Optimizer; Imagewise; SnapSlim; WebPify Pro; LiteLens SEO
Palette: Primary deep teal #0F766E; accent electric lime #A3E635; ink navy #0B1F33; light surface #F4F7F9; warning amber #F59E0B; success green #16A34A. Font: Inter. Style: flat, rounded, light, with a "speedometer + image" icon, original illustration.
