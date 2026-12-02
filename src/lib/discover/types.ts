import type { JobPreferences, JobSource } from "@/generated/prisma/client";

export interface Area {
  name: string;
  titles: string[];
}

/** A job ad as returned by a source, before filtering and scoring. */
export interface RawAd {
  source: JobSource;
  externalId: string;
  title: string;
  company: string | null;
  location: string | null;
  isRemote: boolean;
  url: string | null;
  description: string;
  postedAt: Date | null;
  salary: string | null;
  /** Highest yearly pay the ad states, for the minimum-salary filter. */
  maxYearlySalary: number | null;
  /** Years of experience the source says the ad requires, when it says. */
  yearsRequired: number | null;
  /** Found by the "near <city>" search, so it's already within the radius. */
  nearby: boolean;
  /** The preference area whose search found it (search sources) or whose titles it matched (boards). */
  area: string | null;
  /** The site a JSearch ad was posted on, e.g. "Dice" or "LinkedIn". */
  publisher: string | null;
}

export type Preferences = Omit<JobPreferences, "areas"> & { areas: Area[] };

export const MAX_AREAS = 6;
export const MAX_TITLES_PER_AREA = 6;

/** Reads the stored `areas` JSON defensively. */
export function parseAreas(value: unknown): Area[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((a) => ({
      name: typeof a?.name === "string" ? a.name.trim() : "",
      titles: Array.isArray(a?.titles)
        ? a.titles.filter((t: unknown): t is string => typeof t === "string" && t.trim() !== "").map((t: string) => t.trim())
        : [],
    }))
    .filter((a) => a.name && a.titles.length)
    .slice(0, MAX_AREAS)
    .map((a) => ({ ...a, titles: a.titles.slice(0, MAX_TITLES_PER_AREA) }));
}

export function toPreferences(row: JobPreferences): Preferences {
  return { ...row, areas: parseAreas(row.areas) };
}

/** Years an ad may ask for: the user's setting, or two more than their experience. */
export function yearsCeiling(prefs: Pick<Preferences, "maxYearsRequired" | "experienceYears">) {
  return prefs.maxYearsRequired ?? prefs.experienceYears + 2;
}
