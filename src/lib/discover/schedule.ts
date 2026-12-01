import { db } from "@/lib/db";
import { beginSearch, runSearch } from "./run";

const CHECK_EVERY_MS = 60 * 60 * 1000;
const RUN_EVERY_MS = 12 * 60 * 60 * 1000;
// Half a check of slack, so a run that finished just under 12 hours ago isn't pushed to the next hourly check.
const DUE_AFTER_MS = RUN_EVERY_MS - CHECK_EVERY_MS / 2;

declare global {
  var jobSearchTimer: ReturnType<typeof setInterval> | undefined;
}

/** Checks hourly for users whose twice-daily search is due. Started once per server process. */
export function startJobSearchSchedule() {
  if (process.env.DISCOVER_SCHEDULE === "off" || globalThis.jobSearchTimer) return;
  globalThis.jobSearchTimer = setInterval(() => void runDueSearches(), CHECK_EVERY_MS);
  // First check shortly after start, not during boot.
  setTimeout(() => void runDueSearches(), 60_000);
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
