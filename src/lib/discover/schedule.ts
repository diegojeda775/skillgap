import { db } from "@/lib/db";
import { retryUnavailableContactSearches } from "@/lib/jobs/follow-up";
import { beginSearch, runSearch } from "./run";

const CHECK_EVERY_MS = 60 * 60 * 1000;
const RUN_EVERY_MS = 12 * 60 * 60 * 1000;
// Half a check of slack, so a run that finished just under 12 hours ago isn't pushed to the next hourly check.
const DUE_AFTER_MS = RUN_EVERY_MS - CHECK_EVERY_MS / 2;
/** Found jobs, and tracker jobs still at Found or Saved, are deleted this long after they were added. */
export const KEEP_JOBS_DAYS = 14;

declare global {
  var jobSearchTimer: ReturnType<typeof setInterval> | undefined;
}

/** Checks hourly for users whose twice-daily search is due. Started once per server process. */
export function startJobSearchSchedule() {
  if (process.env.DISCOVER_SCHEDULE === "off" || globalThis.jobSearchTimer) return;
  const check = async () => {
    await deleteOldJobs();
    await runDueSearches();
    // Follow-up contact searches that ran while web search was down.
    await retryUnavailableContactSearches().catch((error) => console.error("Retrying contact searches failed", error));
  };
  globalThis.jobSearchTimer = setInterval(() => void check(), CHECK_EVERY_MS);
  // First check shortly after start, not during boot.
  setTimeout(() => void check(), 60_000);
}

/**
 * Deletes search results (new, added and dismissed) and tracker jobs still at Found or Saved
 * that were added more than KEEP_JOBS_DAYS ago. Jobs moved on to Outreach, Applied or later stay.
 * Searches only keep ads from the past day, so deleted results don't come back.
 */
export async function deleteOldJobs() {
  const before = new Date(Date.now() - KEEP_JOBS_DAYS * 24 * 60 * 60 * 1000);
  try {
    const [found, jobs] = await db.$transaction([
      db.foundJob.deleteMany({ where: { createdAt: { lt: before } } }),
      db.job.deleteMany({ where: { createdAt: { lt: before }, stage: { in: ["FOUND", "SAVED"] } } }),
    ]);
    if (found.count || jobs.count) console.log(`Deleted ${found.count} found jobs and ${jobs.count} saved jobs older than ${KEEP_JOBS_DAYS} days`);
  } catch (error) {
    console.error("Deleting old jobs failed", error);
  }
}

export async function runDueSearches() {
  try {
    const due = await db.jobPreferences.findMany({
      where: { autoSearch: true, OR: [{ lastRunAt: null }, { lastRunAt: { lt: new Date(Date.now() - DUE_AFTER_MS) } }] },
      select: { userId: true, areas: true },
    });
    // One user at a time keeps AI and API usage steady.
    for (const { userId, areas } of due) {
      if (!Array.isArray(areas) || areas.length === 0) continue;
      const runId = await beginSearch(userId);
      if (runId) await runSearch(runId);
    }
  } catch (error) {
    console.error("Scheduled job search failed", error);
  }
}
