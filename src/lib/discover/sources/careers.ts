import "server-only";
import { decodeEntities, htmlToText } from "@/lib/ingest/html";
import { fetchJobAd } from "@/lib/ingest/job-url";
import type { RawAd } from "../types";
import { isBlockedSite } from "../filter";
import { boardFromUrl, boardJobs } from "./boards";

/** Sites that charge to apply. Their jobs are kept only when found on the company's own site. */
const PAID_HOSTS = ["jobleads.com", "flexjobs.com"];

/** Sites that make you create an account to apply. Like paid sites, their jobs are kept only when found on the company's own site. */
const ACCOUNT_HOSTS = ["himalayas.app"];

/**
 * Sites that make you sign up before applying, or only pass you on to the employer. Their jobs
 * are looked up on the company's careers site, and keep the original link when not found.
 */
const SIGNUP_HOSTS = [
  "dice.com", "wellfound.com", "linkedin.com", "indeed.com", "ziprecruiter.com", "glassdoor.com", "monster.com",
  "jobgether.com", "jobright.ai", "bebee.com", "talent.com", "jooble.org", "adzuna.com", "snagajob.com",
  "simplyhired.com", "careerbuilder.com", "lensa.com", "recruit.net", "remoterocketship.com", "vaia.com",
  "starbrainview.com", "trabajo.org", "hiringcafe.com", "hiring.cafe", "oneroadmap.io", "dailyremote.com",
  "entryleveltechnology.com", "clearancejobs.com", "helpwelp.com", "builtin.com",
  "builtinla.com", "builtinseattle.com", "builtinchicago.com", "builtinaustin.com", "builtinnyc.com",
  "builtinsf.com", "builtinboston.com", "builtincolorado.com", "dedyn.io", "jobilize.com", "tealhq.com",
];

/** Hiring systems employers run their own careers pages on. */
const ATS_HOSTS = [
  "greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "myworkdaysite.com", "icims.com",
  "smartrecruiters.com", "jobvite.com", "workable.com", "bamboohr.com", "recruitee.com", "breezy.hr",
  "applytojob.com", "ultipro.com", "ukg.net", "adp.com", "paylocity.com", "dayforcehcm.com", "taleo.net",
  "oraclecloud.com", "successfactors.com", "successfactors.eu", "rippling.com", "pinpointhq.com", "teamtailor.com",
  "personio.com", "jobs.gem.com", "dover.com", "comeet.com", "comeet.co", "jazzhr.com", "paycomonline.net", "paycor.com", "avature.net",
  "eightfold.ai", "phenompeople.com", "governmentjobs.com", "usajobs.gov", "careerplug.com", "hirebridge.com",
];

export type Gate = "paid" | "account" | "signup" | null;

/** Whether applying through this link needs a paid account, an account on that site, a sign-up, or neither. */
export function applyGate(url: string | null): Gate {
  const host = hostOf(url);
  if (!host) return null;
  if (PAID_HOSTS.some((h) => isHost(host, h))) return "paid";
  if (ACCOUNT_HOSTS.some((h) => isHost(host, h))) return "account";
  if (SIGNUP_HOSTS.some((h) => isHost(host, h))) return "signup";
  return null;
}

export function careersLookupEnabled() {
  return Boolean(process.env.SEARXNG_URL);
}

export interface SearchResult {
  url?: string;
  title?: string;
  content?: string;
}

/**
 * A web search through the SearXNG instance at SEARXNG_URL. Null when it isn't set, the request fails,
 * or search is down: no results while SearXNG reports engines refusing (rate limits, CAPTCHAs).
 */
export async function webSearch(query: string): Promise<SearchResult[] | null> {
  const base = process.env.SEARXNG_URL;
  if (!base) return null;
  try {
    const params = new URLSearchParams({ q: query, format: "json" });
    const res = await fetch(`${base.replace(/\/$/, "")}/search?${params}`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: SearchResult[]; unresponsive_engines?: [string, string][] };
    const results = data.results ?? [];
    // Wikipedia and Wikidata don't search the web, and Wikidata refuses automated requests all the time.
    const webDown = (data.unresponsive_engines ?? []).filter(([engine]) => !/^wiki/.test(engine));
    if (!results.length && webDown.length) return null;
    return results;
  } catch {
    return null;
  }
}

/** Web search was down, so a lookup couldn't be made (not the same as finding nothing). */
export class SearchUnavailable extends Error {}

/**
 * Finds the ad's job on the company's own careers site: a web search (through the SearXNG
 * instance at SEARXNG_URL) for the company and title, keeping only results on the company's
 * domain or a hiring system it uses, then opening each to check the title and company match.
 * Returns the ad with that link (and the page's description when fuller), or null. Throws
 * SearchUnavailable when web search is down.
 */
export async function findOnCareersSite(ad: RawAd): Promise<RawAd | null> {
  if (!careersLookupEnabled() || !ad.company) return null;
  const title = coreTitle(ad.title);
  const companyWords = nameWords(ad.company);
  if (!companyWords.length) return null;

  const results = await webSearch(`"${companyName(ad.company)}" ${title} careers`);
  if (!results) throw new SearchUnavailable();

  const want = titleWords(title);
  // Job pages must look like this job already; a company's whole board or Workday site is searched inside.
  const candidates = results
    .filter((r) => r.url && !isBlockedSite(r.url) && isEmployerSite(r.url, companyWords) && (isSearchable(r.url) || overlap(want, titleWords(r.title ?? "")) >= 0.6))
    .slice(0, 4);
  for (const c of candidates) {
    try {
      const job = await jobAt(c.url!, title, want);
      // It must be this job at this company, not a list of jobs or another posting.
      if (!job || overlap(want, titleWords(job.title)) < 0.75) continue;
      const text = `${job.title} ${job.text.slice(0, 5_000)} ${job.url}`.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (!text.includes(companyWords.join(""))) continue;
      // An on-site job must be in the same city: staffing firms post one title in many cities.
      const city = ad.isRemote ? null : (ad.location ?? "").split(",")[0].toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (city && city.length > 2 && !text.includes(city)) continue;
      return {
        ...ad,
        url: job.url,
        description: job.text.length > ad.description.length * 0.6 ? [ad.title, ad.location, job.text].filter(Boolean).join("\n\n") : ad.description,
        publisher: `${companyName(ad.company)} careers`,
      };
    } catch {
      // Closed, needs JavaScript, or blocks automated visits: try the next result.
    }
  }
  return null;
}

interface FoundJob {
  url: string;
  title: string;
  text: string;
}

/** A Greenhouse, Lever or Ashby board, or a Workday site, which can be searched for the job. */
function isSearchable(url: string) {
  return Boolean(boardFromUrl(url) || workdaySite(url));
}

/** The job at a link: a posting on a board or Workday site (found by title when the link is the whole board), or a careers page. */
async function jobAt(url: string, title: string, want: string[]): Promise<FoundJob | null> {
  const board = boardFromUrl(url);
  if (board) {
    const jobs = await boardJobs({ ...board, name: board.boardToken });
    const best = bestByTitle(jobs.map((j) => ({ url: j.url ?? "", title: j.title, text: j.description })), want);
    return best?.url ? best : null;
  }
  const wd = workdaySite(url);
  if (wd) return workdayJob(wd, title, want);
  const page = await fetchJobAd(url);
  return { url, title: page.title ?? "", text: page.text };
}

function bestByTitle(jobs: FoundJob[], want: string[]) {
  let best: FoundJob | null = null;
  let score = 0;
  for (const j of jobs) {
    const s = overlap(want, titleWords(j.title)) - titleWords(j.title).length * 0.001;
    if (s > score) [best, score] = [j, s];
  }
  return best;
}

interface WorkdaySite {
  origin: string;
  api: string;
  /** "/job/…" when the link is a posting. */
  jobPath: string | null;
}

/** https://pennmutual.wd1.myworkdayjobs.com/en-US/_penn-careers/job/Support-Technician-I_R-100727 → its JSON API. */
function workdaySite(url: string): WorkdaySite | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/\.(myworkdayjobs|myworkdaysite)\.com$/.test(u.hostname)) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  if (/^[a-z]{2}-[A-Z]{2}$/.test(parts[0] ?? "")) parts.shift();
  const site = parts[0];
  if (!site || site === "wday") return null;
  const tenant = u.hostname.split(".")[0];
  const jobAt = parts.indexOf("job");
  return {
    origin: `${u.origin}/${site}`,
    api: `${u.origin}/wday/cxs/${tenant}/${site}`,
    jobPath: jobAt > 0 ? `/${parts.slice(jobAt).join("/")}` : null,
  };
}

async function workdayJob(wd: WorkdaySite, title: string, want: string[]): Promise<FoundJob | null> {
  // Links from search results often leave out part of the posting's path; search the site then.
  return (wd.jobPath ? await workdayPosting(wd, wd.jobPath) : null) ?? (await workdaySearch(wd, title, want));
}

async function workdaySearch(wd: WorkdaySite, title: string, want: string[]): Promise<FoundJob | null> {
  const res = await workdayFetch(`${wd.api}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ limit: 20, offset: 0, searchText: title, appliedFacets: {} }),
  });
  if (!res.ok) return null;
  const postings = ((await res.json()) as { jobPostings?: { title?: string; externalPath?: string }[] }).jobPostings ?? [];
  const path = bestByTitle(postings.map((p) => ({ url: p.externalPath ?? "", title: p.title ?? "", text: "" })), want)?.url;
  return path ? workdayPosting(wd, path) : null;
}

async function workdayPosting(wd: WorkdaySite, path: string): Promise<FoundJob | null> {
  const res = await workdayFetch(wd.api + path, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  const d = ((await res.json()) as { jobPostingInfo?: { title?: string; jobDescription?: string; externalUrl?: string; location?: string } }).jobPostingInfo;
  if (!d?.title) return null;
  return {
    url: d.externalUrl ?? wd.origin + path,
    title: d.title,
    text: [d.title, d.location, htmlToText(decodeEntities(d.jobDescription ?? ""))].filter(Boolean).join("\n\n"),
  };
}

/** Workday's sites answer 429 to quick repeats (the city search uses them too): wait and try again, twice. */
async function workdayFetch(url: string, init: RequestInit) {
  for (const wait of [5_000, 15_000]) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    if (res.status !== 429) return res;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
}

/** On the company's own domain ("careers.nttdata.com") or a hiring system's ("boards.greenhouse.io"). */
function isEmployerSite(url: string, companyWords: string[]) {
  const host = hostOf(url);
  if (!host || applyGate(url)) return false;
  if (ATS_HOSTS.some((h) => isHost(host, h))) return true;
  const joined = companyWords.join("");
  const flat = host.replace(/[^a-z0-9]/g, "");
  // The name's first words run together ("Bio-Rad Laboratories" → careers.bio-rad.com), when long enough to be telling.
  const prefixes = companyWords.map((_, i) => companyWords.slice(0, i + 1).join("")).filter((p) => p.length >= 5);
  return flat.includes(joined) || prefixes.some((p) => flat.includes(p)) || (companyWords[0].length >= 5 && host.split(".").some((part) => part.includes(companyWords[0])));
}

/** "IT Support Technician I — First-Line Help Desk" → "IT Support Technician I": JobLeads and others pad titles. */
export function coreTitle(title: string) {
  const t = title
    .replace(/^\s*(remote|hybrid|on-?site)\b[\s:–—-]*/i, "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .trim();
  const cut = t.split(/\s+[—–|]\s+|\s+-\s+|:\s+|,\s+/)[0].trim();
  return cut.split(/\s+/).length >= 2 ? cut : t;
}

/** "Penn Mutual Life Insurance Co." → "Penn Mutual Life Insurance". */
export function companyName(company: string) {
  return company.replace(/,?\s*\b(inc|llc|ltd|corp|corporation|co|plc|lp|llp)\b\.?$/i, "").trim();
}

export function nameWords(company: string) {
  return companyName(company)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(the|group|holdings|usa|us|na|north america|technologies|technology)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function titleWords(title: string) {
  return title
    .toLowerCase()
    .replace(/\bfull[\s-]?stack\b/g, "fullstack")
    .replace(/\b(help|service)[\s-]?desk\b/g, "helpdesk")
    .replace(/\b(remote|hybrid|onsite|on-site|the|and|of|for|a|an|job|jobs|careers?|at|in)\b/g, " ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Share of the wanted words found in the other title. */
function overlap(want: string[], got: string[]) {
  if (!want.length) return 0;
  const set = new Set(got);
  return want.filter((w) => set.has(w)).length / want.length;
}

function hostOf(url: string | null) {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function isHost(host: string, domain: string) {
  return host === domain || host.endsWith(`.${domain}`);
}
