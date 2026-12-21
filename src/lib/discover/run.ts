import "server-only";
import type { FoundJob } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { createJobRecord } from "@/lib/jobs/create";
import { resumeForAnalysis } from "@/lib/resume/skills";
import { MAX_AGE_HOURS, dropReason, jobKey, matchArea, parseYearsRequired } from "./filter";
import { scoreAds } from "./score";
import { ApifyStop, apifyEnabled, apifyMaxResults, diceModes, searchDice, searchWellfound } from "./sources/apify";
import { boardFromUrl, boardJobs, isBoardSource } from "./sources/boards";
import { applyGate, careersLookupEnabled, findOnCareersSite, SearchUnavailable } from "./sources/careers";
import { searchGreenhouse } from "./sources/greenhouse";
import { ASHBY_BOARDS, BLOCKED_GREENHOUSE_BOARDS, GREENHOUSE_BOARDS, LEVER_BOARDS } from "./sources/greenhouse-boards";
import { jsearchQueries, searchJSearch } from "./sources/jsearch";
import { searchGovJobs, searchWorkday } from "./sources/local";
import { metroFor } from "./sources/metros";
import { searchRemoteBoards } from "./sources/remote-boards";
import { type Preferences, type RawAd, toPreferences } from "./types";

/** Ads scored per run; the rest are picked up by the next run. */
const MAX_SCORED = 40;
/** Jobs a single run may put on the tracker. */
const MAX_AUTO_ADD = 10;
const STALE_RUN_MS = 30 * 60 * 1000;
/** Failed fetches in a row before a learned board is no longer searched. */
const MAX_BOARD_FAILURES = 3;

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

    const [seenFound, seenJobs] = await Promise.all([
      db.foundJob.findMany({ where: { userId }, select: { source: true, externalId: true, title: true, company: true } }),
      db.job.findMany({ where: { userId }, select: { title: true, company: true, url: true } }),
    ]);
    const seenIds = new Set(seenFound.map((f) => `${f.source}:${f.externalId}`));
    const seenKeys = new Set([...seenFound, ...seenJobs].map((j) => jobKey(j.title, j.company)));
    const seenUrls = new Set(seenJobs.map((j) => j.url).filter(Boolean));

    // --- Fetch ---
    // Every source looks for jobs posted in the past 24 hours (MAX_AGE_HOURS in filter.ts).
    // JSearch and Dice are paid per search, so they take one title per area per run, in turn.
    const turn = await db.searchRun.count({ where: { userId, id: { not: runId }, status: "COMPLETE", fetched: { gt: 0 } } });
    const picks = prefs.areas.map((a) => ({ area: a.name, title: a.titles[turn % a.titles.length] }));

    const searchJSearchAll = async () => {
      const found: RawAd[] = [];
      const queries = jsearchQueries(prefs, turn);
      if (!process.env.RAPIDAPI_KEY) {
        warnings.push("RAPIDAPI_KEY isn't set, so JSearch was skipped.");
        return found;
      }
      const left = jsearchMonthlyLimit() - (await jsearchUsedThisMonth(userId));
      const allowed = queries.slice(0, Math.max(0, left));
      if (allowed.length < queries.length) warnings.push("This month's JSearch searches are used up, so some searches were skipped.");
      for (const q of allowed) {
        apiCalls++;
        try {
          found.push(...(await searchJSearch(q, prefs)));
        } catch (error) {
          warnings.push(message(error));
          if (/rejected|limit/i.test(message(error))) break;
        }
      }
      return found;
    };

    const companies = await db.watchedCompany.findMany({ where: { userId } });
    const searchWatched = () =>
      Promise.all(
        companies.map((c) =>
          (isBoardSource(c.source) ? boardJobs({ ...c, source: c.source }) : Promise.resolve([])).catch((error) => {
            warnings.push(`${c.name}: ${message(error)}`);
            return [] as RawAd[];
          }),
        ),
      ).then((lists) => lists.flat());

    // Greenhouse as a site: the built-in boards plus those learned from search results.
    const learned = await db.jobBoard.findMany({ where: { source: "GREENHOUSE", failures: { lt: MAX_BOARD_FAILURES } } });
    const watchedTokens = new Set(companies.filter((c) => c.source === "GREENHOUSE").map((c) => c.boardToken));
    const greenhouseTokens = [...new Set([...GREENHOUSE_BOARDS, ...learned.map((b) => b.boardToken)])].filter(
      (t) => !watchedTokens.has(t) && !BLOCKED_GREENHOUSE_BOARDS.includes(t),
    );
    const searchGreenhouseSite = () =>
      searchGreenhouse(greenhouseTokens, prefs, (ad) => seenIds.has(`GREENHOUSE:${ad.externalId}`) || seenKeys.has(jobKey(ad.title, ad.company))).catch((error) => {
        warnings.push(`Greenhouse: ${message(error)}`);
        return { ads: [], ok: [], failed: [] };
      });

    // Dice and Wellfound through Apify; each run is billed per job, so the cap is shared out.
    let apifyStopped = false;
    const apify = async (site: string, search: () => Promise<RawAd[]>) => {
      if (apifyStopped) return [];
      try {
        return await search();
      } catch (error) {
        if (error instanceof ApifyStop) apifyStopped = true;
        warnings.push(error instanceof ApifyStop ? error.message : `${site}: ${message(error)}`);
        return [];
      }
    };
    const searchDiceAll = async () => {
      const found: RawAd[] = [];
      const modes = diceModes(prefs);
      const perRun = Math.max(4, Math.ceil(apifyMaxResults() / (picks.length * modes.length)));
      // One at a time: the free plan has little memory for parallel runs.
      for (const p of picks) {
        for (const mode of modes) found.push(...(await apify("Dice", () => searchDice(p.title, p.area, mode, prefs, perRun))));
      }
      return found;
    };
    // Only listings worth a full-ad fetch: new, and passing the filters on title, level, location and pay.
    const worthFetching = (ad: RawAd) =>
      !seenIds.has(`${ad.source}:${ad.externalId}`) && !seenKeys.has(jobKey(ad.title, ad.company)) && !dropReason(ad, prefs);
    const searchWellfoundAll = () => apify("Wellfound", () => searchWellfound(picks, prefs, worthFetching));

    // Built-in Lever and Ashby boards, as Greenhouse's are searched.
    const watchedBoards = new Set(companies.map((c) => `${c.source}:${c.boardToken}`));
    const builtInBoards = [
      ...LEVER_BOARDS.map((boardToken) => ({ source: "LEVER" as const, boardToken })),
      ...ASHBY_BOARDS.map((boardToken) => ({ source: "ASHBY" as const, boardToken })),
    ].filter((b) => !watchedBoards.has(`${b.source}:${b.boardToken}`));
    const searchBuiltInBoards = () =>
      Promise.all(builtInBoards.map((b) => boardJobs({ ...b, name: titleCase(b.boardToken) }).catch(() => [] as RawAd[]))).then((l) => l.flat());

    // Free remote boards (Himalayas, Jobicy, We Work Remotely…).
    const allTitles = [...new Set(prefs.areas.flatMap((a) => a.titles))];
    const searchRemote = async () => {
      if (!prefs.remote) return [];
      const { ads, failed } = await searchRemoteBoards(allTitles);
      if (failed.length) warnings.push(`Couldn't read ${failed.join(", ")} this time.`);
      return ads;
    };

    // Employers' own careers sites and government jobs around the user's city, when it's a known metro.
    const metro = metroFor(prefs.city);
    const searchLocal = async () => {
      if (!metro) return [];
      const [workday, gov] = await Promise.all([
        searchWorkday(metro.workday, prefs, MAX_AGE_HOURS).catch(() => ({ ads: [] as RawAd[], failed: ["Workday"] })),
        prefs.onsite ? searchGovJobs(metro.govAgencies, metro.name, prefs).catch(() => [] as RawAd[]) : [],
      ]);
      if (workday.failed.length) warnings.push(`Workday turned away the search for ${workday.failed.join(", ")} (too many requests); they'll be tried next time.`);
      return [...workday.ads, ...gov];
    };

    const [jsearchAds, watchedAds, greenhouse, builtInAds, remoteAds, localAds, diceAds, wellfoundAds] = await Promise.all([
      searchJSearchAll(),
      searchWatched(),
      searchGreenhouseSite(),
      searchBuiltInBoards(),
      searchRemote(),
      searchLocal(),
      apifyEnabled() ? searchDiceAll() : [],
      apifyEnabled() ? searchWellfoundAll() : [],
    ]);
    const ads = [...watchedAds, ...greenhouse.ads, ...builtInAds, ...localAds, ...remoteAds, ...jsearchAds, ...diceAds, ...wellfoundAds];
    const fetched = ads.length;
    await rememberBoards(jsearchAds, greenhouse.ok, greenhouse.failed);

    // --- Dedupe and filter ---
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
    const usable = await preferCareersSites(fresh, prefs, seenUrls, warnings);
    const kept = pickForScoring(usable, prefs);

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
              publisher: ad.publisher,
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

/**
 * The ads worth scoring this run, up to MAX_SCORED: ads whose title matches one of the wanted
 * titles come before ads that are only related, then the newest. No source gets more than its
 * share while others have ads waiting, so one big source can't crowd the rest out.
 */
function pickForScoring(ads: RawAd[], prefs: Preferences): RawAd[] {
  const ranked = [...ads].sort((a, b) => {
    const exact = Number(matchArea(b.title, prefs) !== null) - Number(matchArea(a.title, prefs) !== null);
    return exact || (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0);
  });
  const share = Math.ceil(MAX_SCORED / new Set(ads.map((a) => a.source)).size);
  const perSource = new Map<string, number>();
  const picked: RawAd[] = [];
  const passedOver: RawAd[] = [];
  for (const ad of ranked) {
    const n = perSource.get(ad.source) ?? 0;
    if (n < share) {
      perSource.set(ad.source, n + 1);
      picked.push(ad);
    } else passedOver.push(ad);
  }
  // Room left (some sources had few ads): fill it in rank order.
  return [...picked, ...passedOver].slice(0, MAX_SCORED);
}

/** Career-site lookups per run: each is a web search and a page or two. */
const MAX_CAREERS_LOOKUPS = 30;

/**
 * Jobs whose link needs a sign-up, an account or a paid plan to apply (JobLeads, Himalayas, Dice,
 * LinkedIn…) get the same job's link on the company's own careers site when it can be found. Paid and
 * account-site jobs that aren't found are dropped, so they're looked up first; sign-up ones keep their
 * link. Then best matches and newest come first.
 */
async function preferCareersSites(ads: RawAd[], prefs: Preferences, seenUrls: Set<string | null>, warnings: string[]): Promise<RawAd[]> {
  const gated = ads
    .filter((ad) => applyGate(ad.url))
    .sort((a, b) => {
      const mustFind = Number(applyGate(b.url) !== "signup") - Number(applyGate(a.url) !== "signup");
      const exact = Number(matchArea(b.title, prefs) !== null) - Number(matchArea(a.title, prefs) !== null);
      return mustFind || exact || (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0);
    });
  if (gated.length && !careersLookupEnabled()) warnings.push("SEARXNG_URL isn't set, so jobs on sign-up and paid sites weren't looked up on company sites.");
  const found = new Map<RawAd, RawAd | null>();
  let searchDown = false;
  if (careersLookupEnabled()) {
    for (const ad of gated.slice(0, MAX_CAREERS_LOOKUPS)) {
      try {
        found.set(ad, await findOnCareersSite(ad));
      } catch (error) {
        // Search is down: the rest would fail too.
        if (error instanceof SearchUnavailable) {
          searchDown = true;
          break;
        }
        found.set(ad, null);
      }
    }
  }
  const kept = ads.flatMap((ad) => {
    const gate = applyGate(ad.url);
    if (!gate) return [ad];
    const direct = found.get(ad);
    if (direct) return seenUrls.has(direct.url) ? [] : [direct];
    return gate === "signup" ? [ad] : [];
  });
  if (searchDown) {
    // Not saved, so the next search sees them again while they're under a day old.
    const unchecked = gated.filter((ad) => !found.has(ad) && applyGate(ad.url) !== "signup").length;
    warnings.push(
      `Web search was down (search engines limiting requests), so jobs couldn't be looked up on company sites.` +
        (unchecked ? ` ${unchecked} from Himalayas and paid sites were left out; the next search tries them again if they're under a day old.` : ""),
    );
  }
  return kept;
}

/**
 * Learns Greenhouse boards from job links in search results, so later searches cover those
 * companies too, and tracks learned boards that keep failing (closed or renamed).
 */
async function rememberBoards(searchAds: RawAd[], ok: string[], failed: string[]) {
  try {
    const tokens = new Set<string>();
    for (const ad of searchAds) {
      const board = ad.url ? boardFromUrl(ad.url) : null;
      if (board?.source === "GREENHOUSE" && ![...GREENHOUSE_BOARDS, ...BLOCKED_GREENHOUSE_BOARDS].includes(board.boardToken)) {
        tokens.add(board.boardToken);
      }
    }
    if (tokens.size) {
      await db.jobBoard.createMany({ data: [...tokens].map((boardToken) => ({ source: "GREENHOUSE" as const, boardToken })), skipDuplicates: true });
    }
    if (failed.length) await db.jobBoard.updateMany({ where: { source: "GREENHOUSE", boardToken: { in: failed } }, data: { failures: { increment: 1 } } });
    if (ok.length) await db.jobBoard.updateMany({ where: { source: "GREENHOUSE", boardToken: { in: ok }, failures: { gt: 0 } }, data: { failures: 0 } });
  } catch (error) {
    console.error("Couldn't save learned job boards", error);
  }
}

function titleCase(token: string) {
  return token.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function message(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}
