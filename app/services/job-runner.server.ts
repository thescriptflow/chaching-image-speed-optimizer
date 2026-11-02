import { describeError } from "../lib/errors";
import { JOB_STATUS, type JobType } from "../lib/constants";
import {
  NO_CREDITS,
  optimizeImage,
  restoreImage,
  type ImageRow,
  type OptimizeSettings,
  type OptimizerDeps,
  type ProductContext,
} from "./optimizer.server";

export interface JobItem {
  image: ImageRow;
  product: ProductContext;
}

export interface JobPatch {
  status?: string;
  total?: number;
  processed?: number;
  succeeded?: number;
  skipped?: number;
  failed?: number;
  error?: string | null;
  startedAt?: Date;
  finishedAt?: Date;
}

export interface JobReporter {
  update(jobId: string, patch: JobPatch): Promise<void>;
}

export interface JobSummary {
  succeeded: number;
  skipped: number;
  failed: number;
  stoppedForCredits: boolean;
}

/**
 * Run a job sequentially (one image at a time keeps GraphQL cost and memory
 * low and makes per-image failures easy to isolate). A failure never aborts
 * the whole job; running out of credits stops it early.
 */
export async function runJob(args: {
  jobId: string;
  type: JobType;
  deps: OptimizerDeps;
  reporter: JobReporter;
  items: JobItem[];
  settings: OptimizeSettings;
}): Promise<JobSummary> {
  const { jobId, type, deps, reporter, items, settings } = args;
  const summary: JobSummary = { succeeded: 0, skipped: 0, failed: 0, stoppedForCredits: false };
  await reporter.update(jobId, {
    status: JOB_STATUS.RUNNING,
    total: items.length,
    startedAt: new Date(),
  });

  let processed = 0;
  try {
    for (const item of items) {
      if (type === "restore") {
        const res = await restoreImage(deps, item.image, { jobId });
        if (res.status === "restored") summary.succeeded++;
        else summary.failed++;
      } else {
        const res = await optimizeImage(deps, item.image, settings, item.product, { jobId });
        if (res.status === "optimized") summary.succeeded++;
        else if (res.status === "skipped") {
          if (res.reason === NO_CREDITS) {
            summary.stoppedForCredits = true;
            break;
          }
          summary.skipped++;
        } else summary.failed++;
      }
      processed++;
      await reporter.update(jobId, { processed, ...counts(summary) });
    }
    await reporter.update(jobId, {
      status: JOB_STATUS.COMPLETED,
      processed,
      ...counts(summary),
      error: summary.stoppedForCredits ? "Stopped: out of credits" : null,
      finishedAt: new Date(),
    });
  } catch (err) {
    await reporter.update(jobId, {
      status: JOB_STATUS.FAILED,
      processed,
      ...counts(summary),
      error: describeError(err),
      finishedAt: new Date(),
    });
  }
  return summary;
}

function counts(s: JobSummary) {
  return { succeeded: s.succeeded, skipped: s.skipped, failed: s.failed };
}
