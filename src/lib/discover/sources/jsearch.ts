import "server-only";
import { decodeEntities } from "@/lib/ingest/html";
import type { Preferences, RawAd } from "../types";

const HOST = "jsearch.p.rapidapi.com";
const MAX_DESCRIPTION_CHARS = 30_000;
/**
 * Job sites that charge a subscription to apply. Their listings are rewritten copies whose original
 * usually can't be found on the company's own careers site, so a job listed only there is skipped.
 */
const PAYWALLED = /^jobleads\b/i;

export interface JSearchQuery {
  area: string;
  query: string;
  remote: boolean;
}

/**
 * One query per area and location mode, each for a single title. JSearch no longer honours
 * `"A" OR "B"`, so the titles take turns: `turn` (the number of earlier searches) picks the
 * title, and every title comes up within a few runs without spending more of the monthly budget.
 */
export function jsearchQueries(prefs: Preferences, turn: number): JSearchQuery[] {
  const queries: JSearchQuery[] = [];
  for (const area of prefs.areas) {
    const title = area.titles[turn % area.titles.length];
    if (prefs.remote) queries.push({ area: area.name, query: title, remote: true });
    if (prefs.onsite && prefs.city) queries.push({ area: area.name, query: `${title} in ${prefs.city}`, remote: false });
  }
  return queries;
}

interface JSearchJob {
  job_id?: string;
  job_publisher?: string;
  job_title?: string;
  employer_name?: string;
  job_description?: string;
  job_apply_link?: string;
  job_apply_is_direct?: boolean;
  apply_options?: { publisher?: string; apply_link?: string; is_direct?: boolean }[];
  job_google_link?: string;
  job_city?: string;
  job_state?: string;
  job_country?: string;
  job_location?: string;
  job_is_remote?: boolean;
  job_posted_at_datetime_utc?: string;
  job_min_salary?: number | null;
  job_max_salary?: number | null;
  job_salary_period?: string | null;
  job_salary?: string | null;
  job_required_experience?: { required_experience_in_months?: number | null } | null;
}

/** Runs one JSearch query (one request against the monthly budget). */
export async function searchJSearch(q: JSearchQuery, prefs: Preferences): Promise<RawAd[]> {
  const key = process.env.RAPIDAPI_KEY;
  if (!key) return [];

  const params = new URLSearchParams({
    query: q.query,
    page: "1",
    num_pages: "1",
    country: "us",
    // The past day; the 24-hour cutoff is applied again after fetching.
    date_posted: "today",
  });
  if (q.remote) params.set("work_from_home", "true");
  if (!q.remote && prefs.radiusMiles) params.set("radius", String(Math.round(prefs.radiusMiles * 1.609)));

  const res = await fetch(`https://${HOST}/search-v2?${params}`, {
    headers: { "x-rapidapi-key": key, "x-rapidapi-host": HOST },
    // search-v2 can take most of a minute on a broad query.
    signal: AbortSignal.timeout(75_000),
  });
  if (res.status === 401 || res.status === 403) throw new Error("JSearch rejected the RAPIDAPI_KEY (check the key and that you're subscribed to JSearch).");
  if (res.status === 429) throw new Error("JSearch's monthly or per-second limit was reached.");
  if (!res.ok) throw new Error(`JSearch returned ${res.status}.`);

  // search-v2 nests the jobs under `data.jobs`; the old /search endpoint (now removed) returned `data` as the list.
  const body = (await res.json()) as { data?: JSearchJob[] | { jobs?: JSearchJob[] } };
  const jobs = Array.isArray(body.data) ? body.data : (body.data?.jobs ?? []);
  return jobs.flatMap((j): RawAd[] => {
    if (!j.job_id || !j.job_title || !j.job_description) return [];
    const location = j.job_location || [j.job_city, j.job_state].filter(Boolean).join(", ") || null;
    const months = j.job_required_experience?.required_experience_in_months;
    const apply = applyLink(j);
    if (!apply) return [];
    return [
      {
        source: "JSEARCH",
        externalId: j.job_id,
        title: decodeEntities(j.job_title).trim(),
        company: j.employer_name?.trim() || null,
        location,
        isRemote: Boolean(j.job_is_remote) || q.remote,
        url: apply.url,
        description: j.job_description.slice(0, MAX_DESCRIPTION_CHARS),
        postedAt: j.job_posted_at_datetime_utc ? new Date(j.job_posted_at_datetime_utc) : null,
        salary: salaryText(j),
        maxYearlySalary: yearly(j.job_max_salary ?? j.job_min_salary, j.job_salary_period),
        yearsRequired: months ? Math.round(months / 12) : null,
        nearby: !q.remote,
        area: q.area,
        publisher: apply.publisher,
      },
    ];
  });
}

/** Where to apply: the company's own site when JSearch knows it, else a listing that's free to apply through; null if there's none. */
function applyLink(j: JSearchJob): { url: string | null; publisher: string | null } | null {
  const options = [
    ...(j.apply_options ?? []).map((o) => ({ url: o.apply_link, publisher: o.publisher?.trim(), direct: Boolean(o.is_direct) })),
    { url: j.job_apply_link, publisher: j.job_publisher?.trim(), direct: Boolean(j.job_apply_is_direct) },
  ].filter((o) => o.url);
  const free = options.filter((o) => !PAYWALLED.test(o.publisher ?? ""));
  if (options.length && !free.length) return null;
  const best = free.find((o) => o.direct) ?? free[0];
  return { url: best?.url || j.job_google_link || null, publisher: best?.publisher || null };
}

function salaryText(j: JSearchJob) {
  if (j.job_salary) return j.job_salary;
  if (!j.job_min_salary && !j.job_max_salary) return null;
  const fmt = (n: number) => `$${n >= 1000 ? `${Math.round(n / 1000)}k` : n}`;
  const range = [j.job_min_salary, j.job_max_salary].filter((n): n is number => !!n).map(fmt).join("–");
  const period = j.job_salary_period ? ` / ${j.job_salary_period.toLowerCase()}` : "";
  return range + period;
}

function yearly(amount: number | null | undefined, period: string | null | undefined) {
  if (!amount) return null;
  switch ((period ?? "YEAR").toUpperCase()) {
    case "HOUR":
      return amount * 2080;
    case "MONTH":
      return amount * 12;
    case "WEEK":
      return amount * 52;
    default:
      return amount;
  }
}
