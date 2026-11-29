import "server-only";
import type { PreferencesValues } from "@/components/find/PreferencesForm";
import { db } from "@/lib/db";
import { parseAreas } from "./types";

/** The user's saved preferences for the form, or suggestions when there are none yet. */
export async function preferencesFormValues(userId: string): Promise<{ values: PreferencesValues; saved: boolean }> {
  const row = await db.jobPreferences.findUnique({ where: { userId } });
  if (row) {
    return {
      saved: true,
      values: {
        experienceYears: row.experienceYears,
        areas: parseAreas(row.areas),
        maxYearsRequired: row.maxYearsRequired,
        remote: row.remote,
        onsite: row.onsite,
        city: row.city,
        radiusMiles: row.radiusMiles,
        minSalary: row.minSalary,
        excludeWords: row.excludeWords,
        autoAddScore: row.autoAddScore,
        autoSearch: row.autoSearch,
      },
    };
  }

  // Suggest areas from the jobs already on the tracker; the user edits before saving.
  const jobs = await db.job.findMany({ where: { userId }, select: { title: true }, orderBy: { createdAt: "desc" }, take: 30 });
  const titles = [...new Set(jobs.map((j) => j.title.replace(/\s*\(.*?\)\s*/g, " ").replace(/\s+/g, " ").trim()))];
  const support = titles.filter((t) => /support|help ?desk|it\b|technician|desktop/i.test(t)).slice(0, 4);
  const software = titles.filter((t) => /software|developer|engineer|swe/i.test(t) && !support.includes(t)).slice(0, 4);
  return {
    saved: false,
    values: {
      experienceYears: 0,
      areas: [
        { name: "IT support", titles: support.length ? support : ["IT Support Technician", "Help Desk Analyst"] },
        { name: "Software engineering", titles: software.length ? software : ["Software Engineer", "Junior Software Developer"] },
      ],
      maxYearsRequired: null,
      remote: true,
      onsite: false,
      city: null,
      radiusMiles: 25,
      minSalary: null,
      excludeWords: [],
      autoAddScore: 75,
      autoSearch: true,
    },
  };
}
