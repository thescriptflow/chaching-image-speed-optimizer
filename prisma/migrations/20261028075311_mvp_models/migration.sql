-- CreateTable
CREATE TABLE "ShopSettings" (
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ImageRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "originalMediaId" TEXT,
    "productTitle" TEXT NOT NULL DEFAULT '',
    "position" INTEGER NOT NULL DEFAULT 0,
    "originalUrl" TEXT NOT NULL,
    "optimizedUrl" TEXT,
    "mimeType" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "skipReason" TEXT,
    "error" TEXT,
    "originalBytes" INTEGER,
    "optimizedBytes" INTEGER,
    "backupKey" TEXT,
    "originalAlt" TEXT,
    "originalFilename" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "testMode" BOOLEAN NOT NULL DEFAULT false,
    "total" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "succeeded" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "params" TEXT NOT NULL DEFAULT '{}',
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME
);

-- CreateTable
CREATE TABLE "CreditLedger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "jobId" TEXT,
    "imageId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Backup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "imageId" TEXT NOT NULL,
    "driver" TEXT NOT NULL DEFAULT 'local',
    "key" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "alt" TEXT,
    "sha256" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "restoredAt" DATETIME,
    CONSTRAINT "Backup_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ImageRecord" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ShopSettings_shop_key" ON "ShopSettings"("shop");

-- CreateIndex
CREATE INDEX "ImageRecord_shop_status_idx" ON "ImageRecord"("shop", "status");

-- CreateIndex
CREATE INDEX "ImageRecord_shop_productId_idx" ON "ImageRecord"("shop", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "ImageRecord_shop_mediaId_key" ON "ImageRecord"("shop", "mediaId");

-- CreateIndex
CREATE INDEX "Job_shop_createdAt_idx" ON "Job"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "CreditLedger_shop_idx" ON "CreditLedger"("shop");

-- CreateIndex
CREATE INDEX "Backup_shop_idx" ON "Backup"("shop");

-- CreateIndex
CREATE INDEX "Backup_imageId_idx" ON "Backup"("imageId");
