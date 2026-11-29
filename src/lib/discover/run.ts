import "server-only";
import type { FoundJob } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { createJobRecord } from "@/lib/jobs/create";
import { resumeForAnalysis } from "@/lib/resume/skills";
import { dropReason, jobKey, matchArea, parseYearsRequired } from "./filter";
import { scoreAds } from "./score";
import { boardJobs } from "./sources/boards";
import { jsearchQueries, searchJSearch } from "./sources/jsearch";
import { type Preferences, type RawAd, toPreferences } from "./types";

/** Ads scored per run; the rest are picked up by the next run. */
const MAX_SCORED = 40;
/** Jobs a single run may put on the tracker. */
const MAX_AUTO_ADD = 10;
const STALE_RUN_MS = 30 * 60 * 1000;

export function jsearchMonthlyLimit() {
  return Number(process.env.JSEARCH_MONTHLY_LIMIT) || 180;
}

/** JSearch requests made since the start of this month. */
export async function jsearchUsedThisMonth(userId: string) {
  const start = new Date();
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  const sum = await db.searchRun.aggregate({ where: { userId, startedAt: { gte: start } }, _sum: { apiCalls: true } });
  return sum._sum.apiCalls ?? 0;
}

/** A run that's still going, if any; old RUNNING rows are from a crash and don't count. */
export function activeRun(userId: string) {
  return db.searchRun.findFirst({
    where: { userId, status: "RUNNING", startedAt: { gte: new Date(Date.now() - STALE_RUN_MS) } },
  });
}

/** Creates the run row (the lock) and returns its id, or null when one is already running. */
export async function beginSearch(userId: string) {
  if (await activeRun(userId)) return null;
  const run = await db.searchRun.create({ data: { userId } });
  return run.id;
}

/**
 * Searches every source, filters and scores the ads, saves them as found jobs, and puts
 * the best fits on the tracker's Found column. Takes only ids so it can move to a worker.
 */
export async function runSearch(runId: string) {
  const run = await db.searchRun.findUniqueOrThrow({ where: { id: runId } });
  const { userId } = run;
  const warnings: string[] = [];
  let apiCalls = 0;

  try {
    const row = await db.jobPreferences.findUnique({ where: { userId } });
    const prefs = row ? toPreferences(row) : null;
    if (!prefs || !prefs.areas.length) throw new Error("Set your job preferences first: at least one area with job titles.");
    if (!prefs.remote && !(prefs.onsite && prefs.city)) throw new Error("Choose remote jobs, or on-site/hybrid near a city.");

    // --- Fetch ---
    const ads: RawAd[] = [];
    const queries = jsearchQueries(prefs);
    if (process.env.RAPIDAPI_KEY && queries.length) {
      const left = jsearchMonthlyLimit() - (await jsearchUsedThisMonth(userId));
      const allowed = queries.slice(0, Math.max(0, left));
      if (allowed.length < queries.length) warnings.push("This month's JSearch searches are used up, so some searches were skipped.");
      const firstRun = !prefs.lastRunAt;
      for (const q of allowed) {
        apiCalls++;
        try {
          ads.push(...(await searchJSearch(q, prefs, firstRun)));
        } catch (error) {
          warnings.push(message(error));
          if (/rejected|limit/i.test(message(error))) break;
        }
      }
    } else if (!process.env.RAPIDAPI_KEY) {
      warnings.push("RAPIDAPI_KEY isn't set, so only your watched companies were searched.");
    }

    const companies = await db.watchedCompany.findMany({ where: { userId } });
    const boards = await Promise.all(
      companies.map((c) =>
        (c.source === "JSEARCH" ? Promise.resolve([]) : boardJobs({ ...c, source: c.source })).catch((error) => {
          warnings.push(`${c.name}: ${message(error)}`);
          return [] as RawAd[];
        }),
      ),
    );
    ads.push(...boards.flat());
    const fetched = ads.length;

    // --- Dedupe and filter ---
    const [seenFound, seenJobs] = await Promise.all([
      db.foundJob.findMany({ where: { userId }, select: { source: true, externalId: true, title: true, company: true } }),
      db.job.findMany({ where: { userId }, select: { title: true, company: true, url: true } }),
    ]);
    const seenIds = new Set(seenFound.map((f) => `${f.source}:${f.externalId}`));
    const seenKeys = new Set([...seenFound, ...seenJobs].map((j) => jobKey(j.title, j.company)));
    const seenUrls = new Set(seenJobs.map((j) => j.url).filter(Boolean));

    const fresh: RawAd[] = [];
    for (const ad of ads) {
      const id = `${ad.source}:${ad.externalId}`;
      const key = jobKey(ad.title, ad.company);
      if (seenIds.has(id) || seenKeys.has(key) || (ad.url && seenUrls.has(ad.url))) continue;
      seenIds.add(id);
      seenKeys.add(key);
      if (dropReason(ad, prefs)) continue;
      fresh.push({ ...ad, area: ad.area ?? matchArea(ad.title, prefs) });
    }
    fresh.sort((a, b) => (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0));
    const kept = fresh.slice(0, MAX_SCORED);

    // --- Score ---
    const master = await db.resume.findFirst({ where: { userId, isMaster: true } });
    if (!master) warnings.push("Upload your master resume on your Profile to get fit scores and auto-adding.");
    const fits = master && kept.length ? await scoreAds(kept, resumeForAnalysis(master), prefs) : kept.map(() => null);
    if (master && kept.length && fits.every((f) => f === null)) warnings.push("The AI couldn't score the jobs; check the AI keys in .env.");

    // --- Save ---
    const saved: FoundJob[] = [];
    for (const [i, ad] of kept.entries()) {
      const fit = fits[i];
      try {
        saved.push(
          await db.foundJob.create({
            data: {
              userId,
              area: ad.area,
              source: ad.source,
              externalId: ad.externalId,
              title: ad.title,
              company: ad.company,
              location: ad.location,
              isRemote: ad.isRemote,
              url: ad.url,
              description: ad.description,
              postedAt: ad.postedAt,
              salary: ad.salary,
              yearsRequired: ad.yearsRequired ?? fit?.yearsRequired ?? parseYearsRequired(ad.description),
              fitScore: fit?.fitScore ?? null,
              fitReason: fit?.reason ?? null,
            },
          }),
        );
      } catch {
        // Saved by a concurrent run: the unique index caught it.
      }
    }

    // --- Auto-add the best fits ---
    const best = saved
      .filter((f) => f.fitScore !== null && f.fitScore >= prefs.autoAddScore)
      .sort((a, b) => b.fitScore! - a.fitScore!)
      .slice(0, MAX_AUTO_ADD);
    for (const found of best) await addFoundJob(found);

    await db.$transaction([
      db.jobPreferences.update({ where: { userId }, data: { lastRunAt: new Date() } }),
      db.searchRun.update({
        where: { id: runId },
        data: {
          status: "COMPLETE",
          fetched,
          kept: fresh.length,
          scored: fits.filter(Boolean).length,
          added: best.length,
          apiCalls,
          warnings: [...new Set(warnings)].slice(0, 10),
          finishedAt: new Date(),
        },
      }),
    ]);
  } catch (error) {
    console.error(`Job search ${runId} failed`, error);
    await db.searchRun.update({
      where: { id: runId },
      data: { status: "FAILED", error: message(error), apiCalls, warnings: [...new Set(warnings)].slice(0, 10), finishedAt: new Date() },
    });
  }
}

/** Puts a found job on the tracker's Found column and links the two. */
export async function addFoundJob(found: FoundJob) {
  const job = await createJobRecord({
    userId: found.userId,
    title: found.title,
    company: found.company,
    location: found.isRemote && !/remote/i.test(found.location ?? "") ? [found.location, "Remote"].filter(Boolean).join(" · ") : found.location,
    url: found.url,
    description: found.description,
    salary: found.salary,
    stage: "FOUND",
  });
  await db.foundJob.update({ where: { id: found.id }, data: { status: "ADDED", jobId: job.id } });
  return job;
}

/** After the preferences change, drops new results that no longer pass the filters. */
export async function refilterNew(userId: string, prefs: Preferences) {
  const rows = await db.foundJob.findMany({ where: { userId, status: "NEW" } });
  const drop = rows.filter((f) =>
    dropReason(
      {
        ...f,
        maxYearlySalary: null,
        // Can't re-check the search radius, so trust where it was found.
        nearby: true,
      },
      prefs,
    ),
  );
  if (drop.length) await db.foundJob.deleteMany({ where: { id: { in: drop.map((f) => f.id) } } });
  return drop.length;
}

function message(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}
