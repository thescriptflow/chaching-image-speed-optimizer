-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopSettings" (
    "id" TEXT NOT NULL,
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
    "pagespeedApiKey" TEXT NOT NULL DEFAULT '',
    "pagespeedLimitedAt" TIMESTAMP(3),
    "openaiApiKey" TEXT NOT NULL DEFAULT '',
    "geminiApiKey" TEXT NOT NULL DEFAULT '',
    "onboardingSeenAt" TIMESTAMP(3),
    "onboardingFixedAt" TIMESTAMP(3),
    "onboardingCelebratedAt" TIMESTAMP(3),
    "altWrittenCount" INTEGER NOT NULL DEFAULT 0,
    "renamedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImageRecord" (
    "id" TEXT NOT NULL,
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImageRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditLedger" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "pool" TEXT NOT NULL DEFAULT 'free',
    "refKey" TEXT,
    "jobId" TEXT,
    "imageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Backup" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "imageId" TEXT NOT NULL,
    "driver" TEXT NOT NULL DEFAULT 'local',
    "key" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "alt" TEXT,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "restoredAt" TIMESTAMP(3),

    CONSTRAINT "Backup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Purchase" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "test" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),

    CONSTRAINT "Purchase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditRun" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "productCount" INTEGER NOT NULL DEFAULT 0,
    "imageCount" INTEGER NOT NULL DEFAULT 0,
    "totalBytes" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT NOT NULL DEFAULT '{}',
    "rows" TEXT NOT NULL DEFAULT '[]',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AuditRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpeedTest" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "pageType" TEXT NOT NULL DEFAULT 'home',
    "status" TEXT NOT NULL DEFAULT 'running',
    "score" INTEGER,
    "lcpMs" INTEGER,
    "fcpMs" INTEGER,
    "tbtMs" INTEGER,
    "cls" DOUBLE PRECISION,
    "speedIndexMs" INTEGER,
    "passwordProtected" BOOLEAN NOT NULL DEFAULT false,
    "finalUrl" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "SpeedTest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AltSuggestion" (
    "id" TEXT NOT NULL,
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AltSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScoreSnapshot" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "imageScore" INTEGER NOT NULL,
    "psiScore" INTEGER,
    "flagged" INTEGER NOT NULL DEFAULT 0,
    "images" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScoreSnapshot_pkey" PRIMARY KEY ("id")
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
CREATE UNIQUE INDEX "CreditLedger_refKey_key" ON "CreditLedger"("refKey");

-- CreateIndex
CREATE INDEX "CreditLedger_shop_idx" ON "CreditLedger"("shop");

-- CreateIndex
CREATE INDEX "Backup_shop_idx" ON "Backup"("shop");

-- CreateIndex
CREATE INDEX "Backup_imageId_idx" ON "Backup"("imageId");

-- CreateIndex
CREATE UNIQUE INDEX "Purchase_chargeId_key" ON "Purchase"("chargeId");

-- CreateIndex
CREATE INDEX "Purchase_shop_createdAt_idx" ON "Purchase"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "AuditRun_shop_createdAt_idx" ON "AuditRun"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "SpeedTest_shop_createdAt_idx" ON "SpeedTest"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "AltSuggestion_shop_status_idx" ON "AltSuggestion"("shop", "status");

-- CreateIndex
CREATE INDEX "ScoreSnapshot_shop_createdAt_idx" ON "ScoreSnapshot"("shop", "createdAt");

-- AddForeignKey
ALTER TABLE "Backup" ADD CONSTRAINT "Backup_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ImageRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

