-- CreateTable
CREATE TABLE "Purchase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "price" REAL NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "test" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" DATETIME
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_CreditLedger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "pool" TEXT NOT NULL DEFAULT 'free',
    "refKey" TEXT,
    "jobId" TEXT,
    "imageId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_CreditLedger" ("createdAt", "delta", "id", "imageId", "jobId", "reason", "shop") SELECT "createdAt", "delta", "id", "imageId", "jobId", "reason", "shop" FROM "CreditLedger";
DROP TABLE "CreditLedger";
ALTER TABLE "new_CreditLedger" RENAME TO "CreditLedger";
CREATE UNIQUE INDEX "CreditLedger_refKey_key" ON "CreditLedger"("refKey");
CREATE INDEX "CreditLedger_shop_idx" ON "CreditLedger"("shop");
CREATE TABLE "new_ShopSettings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "quality" INTEGER NOT NULL DEFAULT 80,
    "lossless" BOOLEAN NOT NULL DEFAULT false,
    "autoOptimize" BOOLEAN NOT NULL DEFAULT false,
    "applyAltText" BOOLEAN NOT NULL DEFAULT false,
    "applyFilename" BOOLEAN NOT NULL DEFAULT false,
    "altTemplate" TEXT NOT NULL DEFAULT '{product_title} - {vendor}',
    "filenameTemplate" TEXT NOT NULL DEFAULT '{product_title}-{index}',
    "minBytes" INTEGER NOT NULL DEFAULT 10240,
    "maxDimension" INTEGER NOT NULL DEFAULT 0,
    "freePeriod" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_ShopSettings" ("altTemplate", "applyAltText", "applyFilename", "autoOptimize", "createdAt", "filenameTemplate", "id", "lossless", "maxDimension", "minBytes", "quality", "shop", "updatedAt") SELECT "altTemplate", "applyAltText", "applyFilename", "autoOptimize", "createdAt", "filenameTemplate", "id", "lossless", "maxDimension", "minBytes", "quality", "shop", "updatedAt" FROM "ShopSettings";
DROP TABLE "ShopSettings";
ALTER TABLE "new_ShopSettings" RENAME TO "ShopSettings";
CREATE UNIQUE INDEX "ShopSettings_shop_key" ON "ShopSettings"("shop");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Purchase_chargeId_key" ON "Purchase"("chargeId");

-- CreateIndex
CREATE INDEX "Purchase_shop_createdAt_idx" ON "Purchase"("shop", "createdAt");

