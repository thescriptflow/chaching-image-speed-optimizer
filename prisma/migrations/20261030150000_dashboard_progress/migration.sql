-- AlterTable
ALTER TABLE "ShopSettings" ADD COLUMN "onboardingSeenAt" DATETIME;
ALTER TABLE "ShopSettings" ADD COLUMN "onboardingFixedAt" DATETIME;
ALTER TABLE "ShopSettings" ADD COLUMN "onboardingCelebratedAt" DATETIME;
ALTER TABLE "ShopSettings" ADD COLUMN "altWrittenCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ShopSettings" ADD COLUMN "renamedCount" INTEGER NOT NULL DEFAULT 0;
