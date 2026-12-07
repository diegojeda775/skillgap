import "server-only";
import { decodeEntities, htmlToText } from "@/lib/ingest/html";
import { matchArea } from "../filter";
import type { Preferences, RawAd } from "../types";
import { endOfDay } from "./dates";
import type { WorkdaySite } from "./metros";

const MAX_DESCRIPTION_CHARS = 30_000;
const UA = "Mozilla/5.0 (compatible; SkillGap/1.0)";

/**
 * Searches each Workday careers site for the user's titles. Workday's list says when each job
 * was posted ("Posted Today"), so only the past day's jobs that match a title are opened.
 */
export async function searchWorkday(sites: WorkdaySite[], prefs: Preferences, hours: number): Promise<{ ads: RawAd[]; failed: string[] }> {
  const titles = [...new Set(prefs.areas.flatMap((a) => a.titles))];
  const failed: string[] = [];
  const lists = await Promise.all(
    sites.map(async (co) => {
      const base = `https://${co.host}/wday/cxs/${co.tenant}/${co.site}`;
      const paths = new Set<string>();
      const ads: RawAd[] = [];
      for (const [i, title] of titles.entries()) {
        // Workday's sites answer 429 to quick repeats: space the searches out, and wait once when told to.
        if (i) await sleep(WORKDAY_GAP_MS);
        let postings: { title?: string; externalPath?: string; postedOn?: string }[];
        try {
          let res = await workdaySearch(base, title);
          if (res.status === 429) {
            await sleep(10_000);
            res = await workdaySearch(base, title);
          }
          if (!res.ok) throw new Error(String(res.status));
          postings = ((await res.json()) as { jobPostings?: typeof postings }).jobPostings ?? [];
        } catch {
          failed.push(co.name);
          break;
        }
        for (const p of postings) {
          if (!p.externalPath || !p.title || paths.has(p.externalPath)) continue;
          paths.add(p.externalPath);
          // "Posted Today" / "Posted Yesterday"; "Posted 2 Days Ago" is past the window.
          if (!(hours >= 48 || /today|yesterday/i.test(p.postedOn ?? ""))) continue;
          if (!matchArea(p.title, prefs)) continue;
          const ad = await workdayJob(base, p.externalPath, co.name);
          if (ad) ads.push(ad);
        }
      }
      return ads;
    }),
  );
  return { ads: lists.flat(), failed };
}

/** Pause between a Workday site's requests. */
const WORKDAY_GAP_MS = 2_000;

function workdaySearch(base: string, title: string) {
  return fetch(`${base}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": UA },
    body: JSON.stringify({ limit: 20, offset: 0, searchText: title, appliedFacets: {} }),
    signal: AbortSignal.timeout(20_000),
  });
}

async function workdayJob(base: string, path: string, company: string): Promise<RawAd | null> {
  try {
    await sleep(WORKDAY_GAP_MS);
    const res = await fetch(base + path, { headers: { Accept: "application/json", "User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const d = ((await res.json()) as { jobPostingInfo?: Record<string, unknown> }).jobPostingInfo;
    if (!d || typeof d.title !== "string") return null;
    const extra = Array.isArray(d.additionalLocations) ? d.additionalLocations.filter((l): l is string => typeof l === "string") : [];
    const location = [typeof d.location === "string" ? d.location : null, ...extra].filter(Boolean).join(" / ") || null;
    const remote = /remote/i.test(`${d.remoteType ?? ""} ${location ?? ""}`);
    const text = htmlToText(decodeEntities(String(d.jobDescription ?? "")));
    return {
      source: "WORKDAY",
      externalId: String(d.jobReqId ?? d.id ?? path),
      title: d.title.trim(),
      company,
      location,
      isRemote: remote,
      url: typeof d.externalUrl === "string" ? d.externalUrl : null,
      description: [d.title, location, text].filter(Boolean).join("\n\n").slice(0, MAX_DESCRIPTION_CHARS),
      // The list already said it was posted today or yesterday.
      postedAt: endOfDay(typeof d.startDate === "string" ? d.startDate : null) ?? new Date(),
      salary: null,
      maxYearlySalary: null,
      yearsRequired: null,
      nearby: false,
      area: null,
      publisher: "Workday",
    };
  } catch {
    return null;
  }
}

/** Pages of an agency's newest listings read per search. */
const GOV_PAGES = 3;

/**
 * City and county jobs on governmentjobs.com. Its listing says how long ago each job was posted,
 * so only the past day's jobs that match a title have their bulletin fetched.
 */
export async function searchGovJobs(agencies: Record<string, string>, place: string, prefs: Preferences): Promise<RawAd[]> {
  const lists = await Promise.all(
    Object.entries(agencies).map(async ([agency, name]) => {
      const ads: RawAd[] = [];
      const ids = new Set<string>();
      for (let page = 1; page <= GOV_PAGES; page++) {
        let html: string;
        try {
          const res = await fetch(
            `https://www.governmentjobs.com/careers/home/index?agency=${agency}&page=${page}&sort=PostingDate&isDescendingSort=true`,
            { headers: { "X-Requested-With": "XMLHttpRequest", "User-Agent": UA }, signal: AbortSignal.timeout(20_000) },
          );
          if (!res.ok) break;
          html = await res.text();
        } catch {
          break;
        }
        const items = [...html.matchAll(/data-job-id="(\d+)"[\s\S]*?class="item-details-link"[^>]*>([^<]+)<\/a>[\s\S]*?(Posted [^<]+)</g)];
        if (!items.length) break;
        for (const [, id, rawTitle, posted] of items) {
          if (ids.has(id)) continue;
          ids.add(id);
          if (!/today|yesterday|hours? ago|\b1 day ago/i.test(posted)) continue;
          const title = titleCase(decodeEntities(rawTitle).trim());
          if (!matchArea(title, prefs)) continue;
          const ad = await govJob(agency, id, title, name, place);
          if (ad) ads.push(ad);
        }
      }
      return ads;
    }),
  );
  return lists.flat();
}

async function govJob(agency: string, id: string, title: string, company: string, place: string): Promise<RawAd | null> {
  try {
    const res = await fetch(`https://www.governmentjobs.com/careers/${agency}/jobs/newprint/${id}`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const text = htmlToText(await res.text());
    const opened = /OPENING DATE\W+(\d\d)\/(\d\d)\/(\d{4})/i.exec(text);
    const salary = /SALARY\W+(\$[\d,.]+[^\n]{0,60})/i.exec(text)?.[1]?.trim() ?? null;
    return {
      source: "GOVJOBS",
      externalId: `${agency}:${id}`,
      title,
      company,
      location: place,
      isRemote: false,
      url: `https://www.governmentjobs.com/careers/${agency}/jobs/${id}`,
      description: [title, place, text].join("\n\n").slice(0, MAX_DESCRIPTION_CHARS),
      postedAt: opened ? endOfDay(`${opened[3]}-${opened[1]}-${opened[2]}`) : new Date(),
      salary,
      maxYearlySalary: null,
      yearsRequired: null,
      nearby: true,
      area: null,
      publisher: "governmentjobs.com",
    };
  } catch {
    return null;
  }
}

/** "INFORMATION TECHNOLOGY SUPPORT ANALYST I" → "Information Technology Support Analyst I". */
function titleCase(s: string) {
  return s.toLowerCase().replace(/\b([a-z])([a-z]*)/g, (_, a: string, b: string) => (/^(i|ii|iii|iv|it)$/.test(a + b) ? (a + b).toUpperCase() : a.toUpperCase() + b));
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
