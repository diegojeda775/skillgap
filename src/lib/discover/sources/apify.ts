import "server-only";
import type { Preferences, RawAd } from "../types";
import { applyGate } from "./careers";

const MAX_DESCRIPTION_CHARS = 30_000;
/** Apify's synchronous endpoint waits at most 300 s; leave room for the response. */
const RUN_TIMEOUT_SECS = 270;

// Hosted scrapers on Apify's store, both billed per job and usable on the free plan.
const DICE_ACTOR = "khadinakbar~dice-com-jobs-scraper";
const WELLFOUND_ACTOR = "clearpath~wellfound-api-ppe";

export function apifyEnabled() {
  return Boolean(process.env.APIFY_TOKEN);
}

/** Jobs each site may return per search, which is what Apify bills for. */
export function apifyMaxResults() {
  return Number(process.env.APIFY_MAX_RESULTS) || 15;
}

/** Thrown when Apify won't run anything more this month (or the token is wrong): stop calling it. */
export class ApifyStop extends Error {}

/** Runs an actor, waits for it, and returns its dataset items. */
async function runActor(actor: string, input: object, maxItems: number): Promise<Record<string, unknown>[]> {
  const token = process.env.APIFY_TOKEN;
  if (!token) return [];
  const params = new URLSearchParams({
    timeout: String(RUN_TIMEOUT_SECS),
    // Caps what pay-per-result actors may charge for, whatever the input says.
    maxItems: String(maxItems),
    maxTotalChargeUsd: "0.25",
  });
  const res = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?${params}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout((RUN_TIMEOUT_SECS + 30) * 1000),
  });
  if (res.status === 401) throw new ApifyStop("Apify rejected the APIFY_TOKEN (check the token in .env).");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 402 || res.status === 403 || /limit|credit|usage|exceed/i.test(text)) {
      throw new ApifyStop("This month's Apify credit is used up, so Dice and Wellfound were skipped.");
    }
    if (res.status === 408) throw new Error("timed out.");
    throw new Error(`Apify returned ${res.status}.`);
  }
  const items = (await res.json()) as unknown;
  if (!Array.isArray(items)) return [];
  // Some actors put a run's jobs in one item as `jobs`.
  return items.flatMap((i) => (i && typeof i === "object" && Array.isArray((i as { jobs?: unknown }).jobs) ? (i as { jobs: Record<string, unknown>[] }).jobs : [i]));
}

/** Where a Dice search looks: remote jobs anywhere, or on-site/hybrid jobs near the user's city. */
export type DiceMode = "remote" | "local";

/** The Dice searches the preferences call for: remote and local are separate, since a city search returns only on-site jobs. */
export function diceModes(prefs: Preferences): DiceMode[] {
  return [prefs.remote && "remote", prefs.onsite && prefs.city && "local"].filter((m): m is DiceMode => Boolean(m));
}

/** Searches Dice for one title, remote or near the user's city. One actor run per call. */
export async function searchDice(title: string, area: string, mode: DiceMode, prefs: Preferences, maxItems: number): Promise<RawAd[]> {
  const items = await runActor(
    DICE_ACTOR,
    {
      searchQuery: title,
      ...(mode === "remote"
        ? { workplaceTypes: ["Remote"] }
        : { location: prefs.city, radiusMiles: prefs.radiusMiles ?? 25, workplaceTypes: ["On-Site", "Hybrid"] }),
      postedWithin: "today",
      maxResults: maxItems,
      includeJobDetails: true,
      responseFormat: "concise",
    },
    maxItems,
  );
  return items.flatMap((j): RawAd[] => {
    const jobTitle = str(j.title);
    // The employer's own application page when Dice links to one; applying on Dice needs an account.
    const external = str(j.applyUrl);
    const url = (external && !applyGate(external) ? external : null) ?? str(j.jobUrl) ?? external;
    const description = str(j.description);
    if (!jobTitle || !url || !description) return [];
    const location = str(j.location);
    // Dice marks jobs listed as "Remote / On-Site" as remote; those are on-site somewhere, so only a plain "Remote" counts.
    const isRemote = str(j.workplaceType) === "Remote";
    return [
      {
        source: "DICE",
        // Dice job links end in the job's id.
        externalId: str(j.jobId) ?? url.split("?")[0].split("/").filter(Boolean).pop() ?? url,
        title: jobTitle.trim(),
        company: str(j.companyName)?.trim() || null,
        location,
        isRemote,
        url,
        description: [jobTitle, location, description].filter(Boolean).join("\n\n").slice(0, MAX_DESCRIPTION_CHARS),
        postedAt: date(j.postedAt),
        salary: str(j.salaryText),
        maxYearlySalary: num(j.salaryYearlyMaxEstimate) ?? num(j.salaryYearlyMinEstimate),
        yearsRequired: null,
        nearby: mode === "local",
        area,
        publisher: null,
      },
    ];
  });
}

/** Listings read per Wellfound search, and full ads fetched for those that pass the filters. */
const WELLFOUND_LISTINGS = 12;
const WELLFOUND_DETAILS = 4;

/**
 * Searches Wellfound's remote job pages for each title (wellfound.com/role/r/<title>). Its search
 * results carry no description, so this filters the listings first and then fetches the full ad
 * for just the best few. Each page and each ad is a run, billed per job.
 */
export async function searchWellfound(
  titles: { title: string; area: string }[],
  prefs: Preferences,
  keep: (ad: RawAd) => boolean,
): Promise<RawAd[]> {
  if (!prefs.remote) return [];
  // On Apify's free plan the actor reads only the first URL of a run, so each page is its own run.
  // Titles Wellfound has no page for ("Desktop Support Technician") come back empty for a fraction of a cent.
  const perPage = Math.max(4, Math.ceil(WELLFOUND_LISTINGS / titles.length));
  const listed: RawAd[] = [];
  for (const t of titles) {
    const url = `https://wellfound.com/role/r/${slug(t.title)}`;
    const items = await runActor(WELLFOUND_ACTOR, { urls: [url], onlyRemoteJobs: true, pageLimit: 1, sortBy: "LAST_POSTED" }, perPage);
    listed.push(...items.map((j) => wellfoundAd(j, t.area)).filter((ad): ad is RawAd => ad !== null));
  }
  // `keep` applies the 24-hour cutoff too: Wellfound's role pages also list years-old posts.
  const candidates = listed
    .filter(keep)
    .sort((a, b) => (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0))
    .slice(0, WELLFOUND_DETAILS);
  if (!candidates.length) return [];

  const ads: RawAd[] = [];
  for (const c of candidates) {
    const [detail] = await runActor(WELLFOUND_ACTOR, { urls: [c.url], pageLimit: 1 }, 1);
    const ad = detail ? wellfoundAd(detail, c.area) : null;
    if (ad && ad.description.length > ad.title.length + 200) ads.push(ad);
  }
  return ads;
}

function wellfoundAd(j: Record<string, unknown>, area: string | null): RawAd | null {
  const title = str(j.title)?.trim();
  const url = str(j.url);
  const id = str(j.id);
  if (!title || !url || !id) return null;
  const location = Array.isArray(j.location_names) ? j.location_names.filter((l) => typeof l === "string").join(" / ") || null : null;
  const pay = (j.base_salary ?? null) as { currency?: string; unit?: string; max_value?: number; min_value?: number } | null;
  const max = pay?.currency === "USD" && pay.unit === "YEAR" ? (num(pay.max_value) ?? num(pay.min_value)) : null;
  const posted = num(j.live_start_at);
  return {
    source: "WELLFOUND",
    externalId: id,
    title,
    company: str(j.company_name)?.trim() || null,
    location,
    isRemote: j.remote === true,
    url,
    description: [title, location, str(j.description)].filter(Boolean).join("\n\n").slice(0, MAX_DESCRIPTION_CHARS),
    postedAt: posted ? new Date(posted * 1000) : null,
    salary: str(j.compensation),
    maxYearlySalary: max,
    yearsRequired: num(j.years_experience_min),
    nearby: false,
    area,
    publisher: null,
  };
}

/** "Full Stack Engineer" → "full-stack-engineer", the form Wellfound's role pages use. */
function slug(title: string) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : null;
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function date(v: unknown): Date | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
