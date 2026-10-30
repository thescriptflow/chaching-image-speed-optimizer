/** Shared constants. Safe to import from both server and client code. */

export const BRAND = {
  name: "ChaChing Image Speed Optimizer",
  teal: "#0F766E",
  lime: "#A3E635",
  ink: "#0B1F33",
  /** "ChaChing" money palette */
  green: "#16A34A",
  greenSoft: "#DCFCE7",
  gold: "#F5B400",
  goldSoft: "#FEF3C7",
  red: "#DC2626",
} as const;

export const IMAGE_STATUS = {
  PENDING: "pending",
  SKIPPED: "skipped",
  OPTIMIZING: "optimizing",
  OPTIMIZED: "optimized",
  FAILED: "failed",
  RESTORED: "restored",
} as const;
export type ImageStatus = (typeof IMAGE_STATUS)[keyof typeof IMAGE_STATUS];

export const JOB_STATUS = {
  QUEUED: "queued",
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
} as const;
export type JobStatus = (typeof JOB_STATUS)[keyof typeof JOB_STATUS];

export const JOB_TYPE = {
  OPTIMIZE: "optimize",
  RESTORE: "restore",
  AUTO_OPTIMIZE: "auto_optimize",
} as const;
export type JobType = (typeof JOB_TYPE)[keyof typeof JOB_TYPE];

export const CREDIT_REASON = {
  FREE_TIER_GRANT: "free_tier_grant",
  OPTIMIZE: "optimize",
  REFUND: "refund",
  PURCHASE: "purchase",
  FREE_MONTHLY_TOPUP: "free_monthly_topup",
  AI_ALT: "ai_alt",
} as const;

export const CREDIT_POOL = { FREE: "free", PAID: "paid" } as const;

/** Credits every shop receives on first use and is topped back up to each month (free tier). */
export const FREE_TIER_CREDITS = 100;

export const DEFAULT_SETTINGS = {
  quality: 80,
  lossless: false,
  autoOptimize: false,
  applyAltText: false,
  applyFilename: false,
  altTemplate: "{product_title} - {vendor}",
  filenameTemplate: "{product_title}-{index}",
  minBytes: 10240,
  maxDimension: 0,
} as const;

export const QUALITY_MIN = 1;
export const QUALITY_MAX = 100;

/** Shopify alt text limit (FilesErrorCode.ALT_VALUE_LIMIT_EXCEEDED). */
export const ALT_MAX_LENGTH = 512;
export const FILENAME_MAX_LENGTH = 80;

/** Max images processed per "test" run. */
export const TEST_MODE_PRODUCT_LIMIT = 1;
