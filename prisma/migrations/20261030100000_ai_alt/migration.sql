-- CreateTable
CREATE TABLE "AltSuggestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "oldAlt" TEXT NOT NULL DEFAULT '',
    "newAlt" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT 'ai',
    "status" TEXT NOT NULL DEFAULT 'generating',
    "error" TEXT,
    "charged" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- AlterTable
ALTER TABLE "ShopSettings" ADD COLUMN "openaiApiKey" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE INDEX "AltSuggestion_shop_status_idx" ON "AltSuggestion"("shop", "status");

