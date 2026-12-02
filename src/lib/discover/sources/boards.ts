import "server-only";
import type { JobSource } from "@/generated/prisma/client";
import { UserInputError } from "@/lib/errors";
import { decodeEntities, htmlToText } from "@/lib/ingest/html";
import { fetchJson } from "@/lib/ingest/job-url";
import type { RawAd } from "../types";

const MAX_DESCRIPTION_CHARS = 30_000;

/** Sources that are a single company's job board. */
export type BoardSource = Extract<JobSource, "GREENHOUSE" | "LEVER" | "ASHBY">;

export function isBoardSource(source: JobSource): source is BoardSource {
  return source === "GREENHOUSE" || source === "LEVER" || source === "ASHBY";
}

export interface Board {
  source: BoardSource;
  boardToken: string;
}

/** Reads a company's board from a pasted Greenhouse, Lever or Ashby board or job link. */
export function boardFromUrl(raw: string): Board | null {
  let url: URL;
  try {
    url = new URL(raw.trim().startsWith("http") ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "");
  const first = url.pathname.split("/").filter(Boolean)[0];
  const clean = (t: string | null | undefined) => (t && /^[\w.-]+$/.test(t) ? t.toLowerCase() : null);

  if (/(^|\.)greenhouse\.io$/.test(host)) {
    // boards.greenhouse.io/<token>, job-boards.greenhouse.io/<token>/jobs/…, embed?for=<token>
    const token = clean(url.searchParams.get("for")) ?? clean(first === "embed" ? null : first);
    return token ? { source: "GREENHOUSE", boardToken: token } : null;
  }
  if (host === "jobs.lever.co") return clean(first) ? { source: "LEVER", boardToken: clean(first)! } : null;
  if (host === "jobs.ashbyhq.com") return clean(first) ? { source: "ASHBY", boardToken: clean(first)! } : null;
  return null;
}

/** Checks the board exists and returns the company's display name. */
export async function boardName(board: Board): Promise<string> {
  try {
    if (board.source === "GREENHOUSE") {
      const data = await fetchJson<{ name?: string }>(`https://boards-api.greenhouse.io/v1/boards/${board.boardToken}`);
      return data.name?.trim() || board.boardToken;
    }
    if (board.source === "LEVER") {
      await fetchJson<unknown[]>(`https://api.lever.co/v0/postings/${board.boardToken}?mode=json&limit=1`);
    } else {
      await fetchJson<unknown>(`https://api.ashbyhq.com/posting-api/job-board/${board.boardToken}`);
    }
  } catch {
    throw new UserInputError("Couldn't find that job board. Paste a link to the company's careers page on Greenhouse, Lever or Ashby.");
  }
  return titleCase(board.boardToken);
}

/** Every open job on a company's board. */
export async function boardJobs(board: Board & { name: string }): Promise<RawAd[]> {
  switch (board.source) {
    case "GREENHOUSE":
      return greenhouse(board);
    case "LEVER":
      return lever(board);
    case "ASHBY":
      return ashby(board);
  }
}

async function greenhouse({ boardToken, name }: Board & { name: string }): Promise<RawAd[]> {
  const data = await fetchJson<{
    jobs?: { id: number; title: string; absolute_url?: string; location?: { name?: string }; content?: string; updated_at?: string; first_published?: string }[];
  }>(`https://boards-api.greenhouse.io/v1/boards/${boardToken}/jobs?content=true`);
  return (data.jobs ?? []).map((j) => {
    const location = j.location?.name ?? null;
    return boardAd({
      source: "GREENHOUSE",
      externalId: `${boardToken}:${j.id}`,
      title: j.title,
      company: name,
      location,
      isRemote: /remote/i.test(location ?? ""),
      url: j.absolute_url ?? null,
      description: htmlToText(decodeEntities(j.content ?? "")),
      postedAt: j.first_published ?? j.updated_at ?? null,
    });
  });
}

async function lever({ boardToken, name }: Board & { name: string }): Promise<RawAd[]> {
  const data = await fetchJson<
    {
      id: string;
      text: string;
      hostedUrl?: string;
      createdAt?: number;
      workplaceType?: string;
      categories?: { location?: string; allLocations?: string[]; commitment?: string; team?: string };
      descriptionPlain?: string;
      lists?: { text: string; content: string }[];
      additionalPlain?: string;
      salaryRange?: { min?: number; max?: number; interval?: string; currency?: string };
    }[]
  >(`https://api.lever.co/v0/postings/${boardToken}?mode=json`);
  return data.map((j) => {
    const location = j.categories?.allLocations?.join(" / ") || j.categories?.location || null;
    const lists = (j.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`);
    const max = j.salaryRange?.max ?? j.salaryRange?.min;
    const perYear = max && /hour/i.test(j.salaryRange?.interval ?? "") ? max * 2080 : max;
    return boardAd({
      source: "LEVER",
      externalId: `${boardToken}:${j.id}`,
      title: j.text,
      company: name,
      location,
      isRemote: j.workplaceType === "remote" || /remote/i.test(location ?? ""),
      url: j.hostedUrl ?? null,
      description: [j.descriptionPlain, ...lists, j.additionalPlain].filter(Boolean).join("\n\n"),
      postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : null,
      salary: j.salaryRange?.min ? `$${Math.round(j.salaryRange.min / 1000)}k–$${Math.round((j.salaryRange.max ?? j.salaryRange.min) / 1000)}k` : null,
      maxYearlySalary: perYear ?? null,
    });
  });
}

async function ashby({ boardToken, name }: Board & { name: string }): Promise<RawAd[]> {
  const data = await fetchJson<{
    jobs?: {
      id: string;
      title: string;
      location?: string;
      isRemote?: boolean;
      workplaceType?: string;
      jobUrl?: string;
      descriptionPlain?: string;
      publishedAt?: string;
      isListed?: boolean;
      secondaryLocations?: { location?: string }[];
      compensation?: { compensationTierSummary?: string };
    }[];
  }>(`https://api.ashbyhq.com/posting-api/job-board/${boardToken}?includeCompensation=true`);
  return (data.jobs ?? [])
    .filter((j) => j.isListed !== false)
    .map((j) =>
      boardAd({
        source: "ASHBY",
        externalId: `${boardToken}:${j.id}`,
        title: j.title,
        company: name,
        location: [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)].filter(Boolean).join(" / ") || null,
        // `isRemote` is also set on hybrid jobs; `workplaceType` is the reliable field when present.
        isRemote: j.workplaceType ? j.workplaceType === "Remote" : Boolean(j.isRemote),
        url: j.jobUrl ?? null,
        description: j.descriptionPlain ?? "",
        postedAt: j.publishedAt ?? null,
        salary: j.compensation?.compensationTierSummary ?? null,
      }),
    );
}

/** Builds a RawAd from a board posting; the title and location lead the description. */
export function boardAd(a: {
  source: BoardSource;
  externalId: string;
  title: string;
  company: string;
  location: string | null;
  isRemote: boolean;
  url: string | null;
  description: string;
  postedAt: string | null;
  salary?: string | null;
  maxYearlySalary?: number | null;
}): RawAd {
  const posted = a.postedAt ? new Date(a.postedAt) : null;
  return {
    ...a,
    title: a.title.trim(),
    description: [a.title, a.location, a.description].filter(Boolean).join("\n\n").slice(0, MAX_DESCRIPTION_CHARS),
    postedAt: posted && !Number.isNaN(posted.getTime()) ? posted : null,
    salary: a.salary ?? null,
    maxYearlySalary: a.maxYearlySalary ?? null,
    yearsRequired: null,
    nearby: false,
    area: null,
    publisher: null,
  };
}

function titleCase(token: string) {
  return token.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
