import type { JobSource } from "@/generated/prisma/enums";
import { metroFor } from "./sources/metros";
import { type Preferences, type RawAd, yearsCeiling } from "./types";

// Words that don't tell roles apart.
const FILLER = new Set(["a", "an", "and", "the", "of", "for", "to", "in", "i", "ii", "iii", "iv", "1", "2", "3", "jr", "junior", "entry", "level", "associate", "remote", "hybrid"]);
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|manager|director|head of|architect|vp|vice president|chief)\b/i;
// Levels in a title that ask for more than a few years: "Engineer III", "SDE 3", "Tier 4", "L5".
const HIGH_LEVEL = /\b(iii|iv|v|vi|3|4|5|6|l[4-9]|p[4-9]|e[5-9])\b/i;
// Job nouns that don't say which job: "Help Desk Analyst" and "Deal Desk Analyst" share one.
// Each group is interchangeable ("IT Support Technician" ~ "IT Support Specialist").
const ROLE_GROUPS = [
  ["engineer", "developer", "programmer", "sde", "swe"],
  ["technician", "tech", "specialist", "analyst", "administrator", "admin"],
];
const ROLE_WORDS = new Set(ROLE_GROUPS.flat());
const NON_US = /\b(canada|mexico|brazil|argentina|colombia|uk|united kingdom|england|ireland|europe|emea|apac|latam|germany|france|spain|portugal|netherlands|poland|india|philippines|australia|singapore|japan|estonia|latvia|lithuania|romania|ukraine|serbia|czech|hungary|sweden|norway|denmark|finland|italy|switzerland|austria|belgium|israel|turkey|south africa|nigeria|kenya|egypt|uae|dubai|pakistan|vietnam|thailand|indonesia|malaysia|korea|china|taiwan|hong kong|new zealand|chile|peru|costa rica|uruguay|london|toronto|vancouver|berlin|dublin|amsterdam|paris|bangalore|bengaluru)\b/i;
const US = /\b(us|usa|u\.s\.?|united states|america|anywhere)\b/i;

/** Sources that search by title, so their results only need to be related to one. */
const SEARCHED = new Set<JobSource>(["JSEARCH", "DICE", "WELLFOUND"]);
/** Sources asked for the past day's jobs only, whose ads may come without a date. */
const SEARCHED_BY_DATE = new Set<JobSource>(["JSEARCH", "DICE"]);

/** Only jobs posted this recently are kept. */
export const MAX_AGE_HOURS = 24;

/**
 * Sites whose jobs are never kept: spam reposts (lovestoblog.com's free-hosted "job" blogs) and
 * Himalayas, which makes you create an account to apply. Subdomains count too.
 */
const BLOCKED_SITES = ["lovestoblog.com", "himalayas.app"];

/** Posters whose jobs are never kept, wherever they're listed: the spam sites above post as these. */
const BLOCKED_COMPANIES = ["hirelane"];

/** The job is posted by a blocked company ("HireLane", "Hire Lane"). */
export function isBlockedCompany(company: string | null | undefined) {
  const name = (company ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return !!name && BLOCKED_COMPANIES.includes(name);
}

/** The link is on a blocked site. */
export function isBlockedSite(url: string | null | undefined) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return BLOCKED_SITES.some((site) => host === site || host.endsWith(`.${site}`));
  } catch {
    return false;
  }
}

export type DropReason = "title" | "senior" | "intern" | "old" | "years" | "location" | "salary" | "excluded";

/** Posted within the last MAX_AGE_HOURS. An ad without a date passes only from a source that searched by date. */
export function isRecent(ad: Pick<RawAd, "postedAt" | "source">, now = Date.now()) {
  if (!ad.postedAt) return SEARCHED_BY_DATE.has(ad.source);
  return ad.postedAt.getTime() >= now - MAX_AGE_HOURS * 60 * 60 * 1000;
}

/** Which preference area an ad's title belongs to, or null when it matches none. */
export function matchArea(title: string, prefs: Pick<Preferences, "areas">): string | null {
  const words = tokens(title);
  for (const area of prefs.areas) {
    for (const wanted of area.titles) {
      const want = tokens(wanted);
      if (!want.length) continue;
      // Every word that says what the job is ("help desk", "full stack", "software") must be there.
      // With just one such word, the kind of job ("engineer", "technician") must match or be its
      // equivalent; two are specific enough on their own ("IT Support Engineer" ~ "IT Support Specialist").
      const specific = want.filter((w) => !ROLE_WORDS.has(w));
      const roles = want.filter((w) => ROLE_WORDS.has(w));
      const sameRole = roles.every((r) => ROLE_GROUPS.some((g) => g.includes(r) && g.some((w) => words.includes(w))));
      if (specific.every((w) => words.includes(w)) && (sameRole || specific.length >= 2)) return area.name;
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
  if (isBlockedSite(ad.url) || isBlockedCompany(ad.company)) return "excluded";
  const haystack = `${ad.title}\n${ad.company ?? ""}\n${ad.description}`.toLowerCase();
  if (prefs.excludeWords.some((w) => w.trim() && new RegExp(`\\b${escape(w.trim().toLowerCase())}\\b`).test(haystack))) {
    return "excluded";
  }

  // Search sources already searched for the area's titles; board jobs must match one.
  if (!matchArea(ad.title, prefs) && !(SEARCHED.has(ad.source) && looselyRelated(ad.title, prefs))) return "title";
  if (!isRecent(ad)) return "old";

  if (prefs.experienceYears < 5 && (SENIOR.test(ad.title) || HIGH_LEVEL.test(ad.title))) return "senior";
  // Internships want current students.
  if (prefs.experienceYears >= 1 && /\b(intern|internship|co-?op)\b/i.test(ad.title)) return "intern";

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

/** In the user's city, or anywhere in its metro area when it's a listed one ("Burbank" for Sherman Oaks). */
function cityMatch(location: string, city: string | null) {
  if (!city) return false;
  const metro = metroFor(city);
  if (metro?.places.test(location)) return true;
  const name = city.split(",")[0].trim().toLowerCase();
  return name.length > 1 && location.toLowerCase().includes(name);
}

/**
 * For search results: shares a word with a wanted title that says what the job is ("support",
 * "software", "fullstack"). A job noun alone isn't enough: "Maintenance Technician" isn't an IT job.
 */
function looselyRelated(title: string, prefs: Pick<Preferences, "areas">) {
  const words = tokens(title);
  return prefs.areas.some((a) => a.titles.some((t) => tokens(t).some((w) => w.length > 1 && !ROLE_WORDS.has(w) && words.includes(w))));
}

function tokens(text: string) {
  return text
    .toLowerCase()
    // One spelling for words written several ways: "Full-Stack", "Fullstack", "Help Desk", "Helpdesk".
    .replace(/\bfull[\s-]?stack\b/g, "fullstack")
    .replace(/\bback[\s-]?end\b/g, "backend")
    .replace(/\bfront[\s-]?end\b/g, "frontend")
    .replace(/\b(help|service)[\s-]?desk\b/g, "helpdesk")
    .replace(/\binformation technology\b/g, "it")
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
