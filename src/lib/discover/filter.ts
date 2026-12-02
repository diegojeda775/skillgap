import type { JobSource } from "@/generated/prisma/enums";
import { type Preferences, type RawAd, yearsCeiling } from "./types";

// Words that don't tell roles apart.
const FILLER = new Set(["a", "an", "and", "the", "of", "for", "to", "in", "i", "ii", "iii", "iv", "1", "2", "3", "jr", "junior", "entry", "level", "associate", "remote", "hybrid"]);
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|manager|director|head of|architect|vp|vice president|chief)\b/i;
const NON_US = /\b(canada|mexico|brazil|argentina|colombia|uk|united kingdom|england|ireland|europe|emea|apac|latam|germany|france|spain|portugal|netherlands|poland|india|philippines|australia|singapore|japan|estonia|latvia|lithuania|romania|ukraine|serbia|czech|hungary|sweden|norway|denmark|finland|italy|switzerland|austria|belgium|israel|turkey|south africa|nigeria|kenya|egypt|uae|dubai|pakistan|vietnam|thailand|indonesia|malaysia|korea|china|taiwan|hong kong|new zealand|chile|peru|costa rica|uruguay|london|toronto|vancouver|berlin|dublin|amsterdam|paris|bangalore|bengaluru)\b/i;
const US = /\b(us|usa|u\.s\.?|united states|america|anywhere)\b/i;

/** Sources that search by title, so their results only need to be related to one. */
const SEARCHED = new Set<JobSource>(["JSEARCH", "DICE", "WELLFOUND"]);

export type DropReason = "title" | "senior" | "years" | "location" | "salary" | "excluded";

/** Which preference area an ad's title belongs to, or null when it matches none. */
export function matchArea(title: string, prefs: Pick<Preferences, "areas">): string | null {
  const words = tokens(title);
  for (const area of prefs.areas) {
    for (const wanted of area.titles) {
      const want = tokens(wanted);
      if (!want.length) continue;
      const shared = want.filter((w) => words.includes(w)).length;
      // Every word of a short title ("Software Engineer"), or at least two of a longer one
      // ("IT Support Technician" ~ "IT Support Specialist").
      if (shared >= Math.min(2, want.length) && shared >= Math.ceil(want.length / 2)) return area.name;
    }
  }
  return null;
}

/**
 * Years of experience an ad asks for, read from phrases like "3+ years of experience" or
 * "2-4 years in IT support". Takes the highest minimum stated near the word "experience".
 */
export function parseYearsRequired(text: string): number | null {
  let best: number | null = null;
  const re = /(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*\d{1,2}\s*\+?\s*)?(?:years?|yrs?)\b(?=([^.\n]{0,60}))/gi;
  for (const m of text.matchAll(re)) {
    const years = Number(m[1]);
    const after = m[2] ?? "";
    const before = text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
    if (years > 15) continue;
    if (!/experience|exp\b|working|professional|support|engineering|development|industry|in a\b|in an\b|with\b/i.test(after + before)) continue;
    // "over the last 2 years", "within 3 years of hire" aren't requirements.
    if (/\b(last|past|within|after|founded|ago|history)\s*$/i.test(before.trim()) || /\bago\b|\bof (hire|employment|starting)/i.test(after)) continue;
    best = best === null ? years : Math.max(best, years);
  }
  return best;
}

/** Returns why the ad should be skipped, or null to keep it. */
export function dropReason(ad: RawAd, prefs: Preferences): DropReason | null {
  const haystack = `${ad.title}\n${ad.company ?? ""}\n${ad.description}`.toLowerCase();
  if (prefs.excludeWords.some((w) => w.trim() && new RegExp(`\\b${escape(w.trim().toLowerCase())}\\b`).test(haystack))) {
    return "excluded";
  }

  // Search sources already searched for the area's titles; board jobs must match one.
  if (!matchArea(ad.title, prefs) && !(SEARCHED.has(ad.source) && looselyRelated(ad.title, prefs))) return "title";

  if (prefs.experienceYears < 5 && SENIOR.test(ad.title)) return "senior";

  const years = ad.yearsRequired ?? parseYearsRequired(ad.description);
  if (years !== null && years > yearsCeiling(prefs)) return "years";

  if (!locationOk(ad, prefs)) return "location";

  if (prefs.minSalary && ad.maxYearlySalary && ad.maxYearlySalary < prefs.minSalary) return "salary";
  return null;
}

function locationOk(ad: RawAd, prefs: Preferences) {
  const where = ad.location ?? "";
  if (ad.isRemote) {
    if (!prefs.remote) return prefs.onsite && cityMatch(where, prefs.city);
    // Remote, but only from another country.
    return !(NON_US.test(where) && !US.test(where));
  }
  if (!prefs.onsite) return false;
  return ad.nearby || cityMatch(where, prefs.city);
}

function cityMatch(location: string, city: string | null) {
  if (!city) return false;
  const name = city.split(",")[0].trim().toLowerCase();
  return name.length > 1 && location.toLowerCase().includes(name);
}

/** For search results: shares at least one meaningful word with a wanted title. */
function looselyRelated(title: string, prefs: Pick<Preferences, "areas">) {
  const words = tokens(title);
  return prefs.areas.some((a) => a.titles.some((t) => tokens(t).some((w) => w.length > 2 && words.includes(w))));
}

function tokens(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9+#]+/g, " ")
    .split(" ")
    .filter((w) => w && !FILLER.has(w));
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Normalized title + company, to spot the same job listed on several boards. */
export function jobKey(title: string, company: string | null) {
  const norm = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  return `${norm(title)}|${norm(company ?? "")}`;
}
