import "server-only";
import type { Preferences, RawAd } from "../types";

const MAX_DESCRIPTION_CHARS = 30_000;
/** Apify's synchronous endpoint waits at most 300 s; leave room for the response. */
const RUN_TIMEOUT_SECS = 270;

// Hosted scrapers on Apify's store, both pay-per-result and usable on the free plan.
const DICE_ACTOR = "khadinakbar~dice-com-jobs-scraper";
const WELLFOUND_ACTOR = "cirkit~wellfound-jobs-scraper";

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

/** Searches Dice for one title. One actor run per call. */
export async function searchDice(title: string, area: string, prefs: Preferences, firstRun: boolean, maxItems: number): Promise<RawAd[]> {
  const nearCity = prefs.onsite && prefs.city ? prefs.city : null;
  const items = await runActor(
    DICE_ACTOR,
    {
      searchQuery: title,
      // With a city, Dice also returns remote jobs; without one, ask for remote only.
      ...(nearCity ? { location: nearCity, radiusMiles: prefs.radiusMiles ?? 25 } : { workplaceTypes: ["Remote"] }),
      ...(nearCity && !prefs.remote ? { workplaceTypes: ["On-Site", "Hybrid"] } : {}),
      postedWithin: firstRun ? "any" : "7days",
      maxResults: maxItems,
      includeJobDetails: true,
      responseFormat: "concise",
    },
    maxItems,
  );
  return items.flatMap((j): RawAd[] => {
    const jobTitle = str(j.title);
    const url = str(j.jobUrl) ?? str(j.applyUrl);
    const description = str(j.description);
    if (!jobTitle || !url || !description) return [];
    const location = str(j.location);
    const isRemote = j.isRemote === true || /remote/i.test(str(j.workplaceType) ?? "");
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
        nearby: Boolean(nearCity) && !isRemote,
        area,
        publisher: null,
      },
    ];
  });
}

/** Searches Wellfound for each area's title, remote and/or in the user's city. One actor run. */
export async function searchWellfound(titles: { title: string; area: string }[], prefs: Preferences, maxItems: number): Promise<RawAd[]> {
  const locations = [prefs.remote && "remote", prefs.onsite && prefs.city ? prefs.city.split(",")[0].trim() : null].filter(
    (l): l is string => Boolean(l),
  );
  const items = await runActor(
    WELLFOUND_ACTOR,
    { roles: titles.map((t) => t.title), locations, includeDescription: true, maxItems, maxPagesPerQuery: 1 },
    maxItems,
  );
  return items.flatMap((j): RawAd[] => {
    const jobTitle = str(j.title);
    const url = str(j.jobUrl);
    const description = str(j.description);
    if (!jobTitle || !url || !description) return [];
    const location = Array.isArray(j.locationNames) ? j.locationNames.filter((l) => typeof l === "string").join(" / ") || null : null;
    const isRemote = j.isRemote === true;
    const searched = str(j.searchRole)?.toLowerCase();
    const max = num(j.salaryMax);
    return [
      {
        source: "WELLFOUND",
        externalId: str(j.jobId) ?? String(j.jobId ?? url),
        title: jobTitle.trim(),
        company: str(j.companyName)?.trim() || null,
        location,
        isRemote,
        url,
        description: [jobTitle, location, description].filter(Boolean).join("\n\n").slice(0, MAX_DESCRIPTION_CHARS),
        postedAt: date(j.postedAt),
        salary: str(j.compensation),
        maxYearlySalary: max && (str(j.salaryCurrency) ?? "USD") === "USD" ? max : null,
        yearsRequired: num(j.yearsExperienceMin),
        // Wellfound's city searches are by metro area, so treat on-site results there as nearby.
        nearby: !isRemote && locations.length > 0 && prefs.onsite,
        area: titles.find((t) => t.title.toLowerCase() === searched)?.area ?? null,
        publisher: null,
      },
    ];
  });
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
