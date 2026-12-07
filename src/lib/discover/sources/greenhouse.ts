import "server-only";
import { decodeEntities, htmlToText } from "@/lib/ingest/html";
import { fetchJson } from "@/lib/ingest/job-url";
import { dropReason } from "../filter";
import type { Preferences, RawAd } from "../types";
import { boardAd } from "./boards";

/** Boards fetched at once. */
const CONCURRENCY = 8;
/** Full ads fetched per search; the newest matches win, the rest come up next time. */
const MAX_DETAILS = 40;

interface ListedJob {
  id: number;
  title: string;
  absolute_url?: string;
  location?: { name?: string };
  company_name?: string;
  updated_at?: string;
  first_published?: string;
}

export interface GreenhouseResult {
  ads: RawAd[];
  /** Boards that answered, and boards that failed (gone or renamed). */
  ok: string[];
  failed: string[];
}

/**
 * Searches Greenhouse as a site: lists the open jobs on every known board (titles only, which is
 * cheap), keeps those that pass the title, seniority and location filters and haven't been seen,
 * then fetches the full ad for just those.
 */
export async function searchGreenhouse(tokens: string[], prefs: Preferences, seen: (ad: RawAd) => boolean): Promise<GreenhouseResult> {
  const ok: string[] = [];
  const failed: string[] = [];
  const candidates: RawAd[] = [];

  await eachLimited(tokens, CONCURRENCY, async (token) => {
    let jobs: ListedJob[];
    try {
      jobs = (await fetchJson<{ jobs?: ListedJob[] }>(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs`)).jobs ?? [];
      ok.push(token);
    } catch {
      failed.push(token);
      return;
    }
    for (const j of jobs) {
      const location = j.location?.name ?? null;
      const ad = boardAd({
        source: "GREENHOUSE",
        externalId: `${token}:${j.id}`,
        title: j.title,
        company: j.company_name?.trim() || token,
        location,
        isRemote: /remote/i.test(location ?? ""),
        url: j.absolute_url ?? null,
        description: "",
        // Not updated_at: editing an old ad would make it look new.
        postedAt: j.first_published ?? null,
      });
      // The description isn't fetched yet, so this checks the title, seniority, location and excluded words in the title.
      if (!seen(ad) && !dropReason(ad, prefs)) candidates.push(ad);
    }
  });

  candidates.sort((a, b) => (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0));
  const ads: RawAd[] = [];
  await eachLimited(candidates.slice(0, MAX_DETAILS), CONCURRENCY, async (ad) => {
    const [token, id] = ad.externalId.split(":");
    try {
      const job = await fetchJson<{ content?: string }>(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs/${id}`);
      const text = htmlToText(decodeEntities(job.content ?? ""));
      ads.push(
        boardAd({
          source: "GREENHOUSE",
          externalId: ad.externalId,
          title: ad.title,
          company: ad.company ?? token,
          location: ad.location,
          isRemote: ad.isRemote,
          url: ad.url,
          description: text,
          postedAt: ad.postedAt?.toISOString() ?? null,
        }),
      );
    } catch {
      // Closed since the list was read.
    }
  });
  return { ads, ok, failed };
}

async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
