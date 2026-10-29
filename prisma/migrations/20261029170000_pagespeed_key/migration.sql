-- AlterTable
ALTER TABLE "ShopSettings" ADD COLUMN "pagespeedApiKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ShopSettings" ADD COLUMN "pagespeedLimitedAt" DATETIME;
