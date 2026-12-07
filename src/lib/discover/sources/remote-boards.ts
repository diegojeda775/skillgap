import "server-only";
import { decodeEntities, htmlToText } from "@/lib/ingest/html";
import type { RawAd } from "../types";
import { parseDate } from "./dates";

const MAX_DESCRIPTION_CHARS = 30_000;
const UA = "Mozilla/5.0 (compatible; SkillGap/1.0)";

/** We Work Remotely categories read on every search. */
const WWR_CATEGORIES = [
  "remote-full-stack-programming-jobs",
  "remote-back-end-programming-jobs",
  "remote-front-end-programming-jobs",
  "remote-devops-sysadmin-jobs",
  "remote-customer-support-jobs",
];

export interface RemoteBoardsResult {
  ads: RawAd[];
  /** Boards that couldn't be read this time. */
  failed: string[];
}

/**
 * Free remote-job boards: Himalayas, Jobicy, RemoteOK, We Work Remotely, Remote First Jobs and
 * Jobspresso. They need no keys; the title, location and age filters pick from them. `queries`
 * are searched on Himalayas, the one that takes a search; the others list all their new jobs.
 */
export async function searchRemoteBoards(queries: string[]): Promise<RemoteBoardsResult> {
  const failed: string[] = [];
  const boards: [string, () => Promise<RawAd[]>][] = [
    ["Himalayas", () => himalayas(queries)],
    ["Jobicy", jobicy],
    ["RemoteOK", remoteOk],
    ["We Work Remotely", weWorkRemotely],
    ["Remote First Jobs", remoteFirstJobs],
    ["Jobspresso", jobspresso],
  ];
  const lists = await Promise.all(
    boards.map(([name, search]) =>
      search().catch(() => {
        failed.push(name);
        return [] as RawAd[];
      }),
    ),
  );
  return { ads: lists.flat(), failed };
}

async function himalayas(queries: string[]) {
  const ads: RawAd[] = [];
  for (const [i, q] of queries.entries()) {
    // Himalayas answers 429 to quick repeats.
    if (i) await sleep(2_000);
    const res = await get(`https://himalayas.app/jobs/api/search?${new URLSearchParams({ q, country: "US" })}`);
    if (res.status === 429) break;
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as { jobs?: Record<string, unknown>[] };
    for (const j of data.jobs ?? []) {
      const locations = Array.isArray(j.locationRestrictions) ? j.locationRestrictions.join(", ") : "";
      const max = num(j.maxSalary);
      ads.push(
        ad("Himalayas", {
          id: str(j.guid) ?? str(j.applicationLink),
          title: str(j.title),
          company: str(j.companyName),
          location: locations || "Anywhere",
          url: str(j.applicationLink) ?? str(j.guid),
          html: str(j.description),
          posted: j.pubDate,
          maxYearlySalary: max && j.salaryPeriod === "annual" && (j.currency ?? "USD") === "USD" ? max : null,
        }),
      );
    }
  }
  return ads;
}

async function jobicy() {
  const data = (await json(`https://jobicy.com/api/v2/remote-jobs?count=100&geo=usa`)) as { jobs?: Record<string, unknown>[] };
  return (data.jobs ?? []).map((j) =>
    ad("Jobicy", {
      id: str(j.id) ?? str(j.url),
      title: str(j.jobTitle),
      company: str(j.companyName),
      location: str(j.jobGeo),
      url: str(j.url),
      html: str(j.jobDescription),
      posted: j.pubDate,
      maxYearlySalary: j.salaryCurrency === "USD" && j.salaryPeriod === "yearly" ? num(j.annualSalaryMax) : null,
    }),
  );
}

async function remoteOk() {
  // The first item is RemoteOK's terms of use.
  const data = (await json("https://remoteok.com/api")) as Record<string, unknown>[];
  return data.slice(1).map((j) =>
    ad("RemoteOK", {
      id: str(j.id),
      title: str(j.position),
      company: str(j.company),
      location: str(j.location),
      url: str(j.url),
      html: str(j.description),
      posted: j.date,
      maxYearlySalary: num(j.salary_max),
    }),
  );
}

async function weWorkRemotely() {
  const ads: RawAd[] = [];
  for (const cat of WWR_CATEGORIES) {
    for (const item of await rss(`https://weworkremotely.com/categories/${cat}.rss`)) {
      // Titles are "Company: Role".
      const [company, ...role] = tag(item, "title").split(": ");
      ads.push(
        ad("We Work Remotely", {
          id: tag(item, "guid") || tag(item, "link"),
          title: role.join(": ") || company,
          company: role.length ? company : null,
          location: tag(item, "region"),
          url: tag(item, "link"),
          html: tag(item, "description"),
          posted: tag(item, "pubDate"),
        }),
      );
    }
  }
  return ads;
}

async function remoteFirstJobs() {
  return (await rss("https://remotefirstjobs.com/rss/jobs.rss")).map((item) => {
    // Titles are "Role at Company".
    const full = tag(item, "title");
    const at = full.lastIndexOf(" at ");
    return ad("Remote First Jobs", {
      id: tag(item, "guid") || tag(item, "link"),
      title: at > 0 ? full.slice(0, at) : full,
      company: at > 0 ? full.slice(at + 4) : null,
      location: null,
      url: tag(item, "link"),
      html: tag(item, "description"),
      posted: tag(item, "pubDate"),
    });
  });
}

async function jobspresso() {
  return (await rss("https://jobspresso.co/feed/?post_type=job_listing")).map((item) => {
    // The creator field is "Company<br>⚲ Location".
    const [company, location] = decodeEntities(tag(item, "dc:creator")).split(/<br\s*\/?>\s*⚲?/i);
    return ad("Jobspresso", {
      id: tag(item, "guid") || tag(item, "link"),
      title: tag(item, "title"),
      company: company?.trim() || null,
      location: location?.replace(/⚲/g, "").trim() || null,
      url: tag(item, "link"),
      html: tag(item, "content:encoded") || tag(item, "description"),
      posted: tag(item, "pubDate"),
    });
  });
}

function ad(
  board: string,
  j: {
    id: string | null;
    title: string | null;
    company: string | null;
    location: string | null;
    url: string | null;
    html: string | null;
    posted: unknown;
    salary?: string | null;
    maxYearlySalary?: number | null;
  },
): RawAd {
  const title = decodeEntities(j.title ?? "").trim();
  const text = htmlToText(decodeEntities(j.html ?? ""));
  return {
    source: "REMOTE_BOARD",
    externalId: `${board}:${j.id ?? j.url ?? title}`,
    title,
    company: j.company ? decodeEntities(j.company).trim() : null,
    location: j.location?.trim() || null,
    isRemote: true,
    url: j.url,
    description: [title, j.location, text].filter(Boolean).join("\n\n").slice(0, MAX_DESCRIPTION_CHARS),
    postedAt: parseDate(j.posted),
    salary: j.salary ?? null,
    maxYearlySalary: j.maxYearlySalary ?? null,
    yearsRequired: null,
    nearby: false,
    area: null,
    publisher: board,
  };
}

function get(url: string) {
  return fetch(url, { headers: { "User-Agent": UA, Accept: "application/json, application/rss+xml, */*" }, signal: AbortSignal.timeout(30_000) });
}

async function json(url: string): Promise<unknown> {
  const res = await get(url);
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

async function rss(url: string): Promise<string[]> {
  const res = await get(url);
  if (!res.ok) throw new Error(String(res.status));
  return [...(await res.text()).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
}

/** A tag's text in an RSS item, unwrapping CDATA. Escaped HTML is left for htmlToText. */
function tag(item: string, name: string) {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(item);
  if (!m) return "";
  const inner = m[1].trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(inner);
  return cdata ? cdata[1] : name === "description" || name === "content:encoded" ? inner : decodeEntities(inner);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : null;
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
