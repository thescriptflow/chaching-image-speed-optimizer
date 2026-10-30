-- CreateTable
CREATE TABLE "ScoreSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "imageScore" INTEGER NOT NULL,
    "psiScore" INTEGER,
    "flagged" INTEGER NOT NULL DEFAULT 0,
    "images" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "ScoreSnapshot_shop_createdAt_idx" ON "ScoreSnapshot"("shop", "createdAt");
