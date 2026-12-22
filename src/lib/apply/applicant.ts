import JSZip from "jszip";
import { CONTACT } from "@/lib/resume/docx";

/** What the app knows about the person applying. Nothing here is guessed. */
export interface Applicant {
  name: string;
  email: string | null;
  phone: string | null;
  location: string | null;
  linkedin: string | null;
  github: string | null;
  website: string | null;
  workAuthorized: boolean | null;
  needsSponsorship: boolean | null;
  usPerson: boolean | null;
  willingToRelocate: boolean | null;
  noticePeriod: string | null;
  minSalary: number | null;
}

interface Prefs {
  applicantName: string | null;
  workAuthorized: boolean | null;
  needsSponsorship: boolean | null;
  usPerson: boolean | null;
  willingToRelocate: boolean | null;
  noticePeriod: string | null;
  minSalary: number | null;
  city: string | null;
}

/** The applicant, from the Profile page's answers and the master resume's contact line and links. */
export async function applicantFrom(prefs: Prefs, resumeText: string, resumeDocx: Uint8Array | null): Promise<Applicant> {
  const head = resumeText.split("\n").slice(0, 8).join("\n");
  const contact = head.split("\n").find((l) => CONTACT.test(l)) ?? "";
  const links = resumeDocx ? await hyperlinks(resumeDocx) : [];
  // Without tracking bits ("?isSelfProfile=true").
  const link = (re: RegExp) => links.find((l) => re.test(l))?.replace(/[?#].*$/, "") ?? null;
  const firstLine = resumeText.split("\n").find((l) => l.trim())?.trim() ?? "";
  return {
    name: prefs.applicantName?.trim() || firstLine,
    email: contact.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? null,
    phone: contact.match(/\+?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/)?.[0] ?? null,
    // The resume's city ("Los Angeles, CA") before the search area's: location pickers know cities, not neighborhoods.
    location: contact.match(/[A-Z][a-zA-Z .]+,\s*[A-Z]{2}\b/)?.[0]?.trim() || prefs.city?.trim() || null,
    linkedin: link(/linkedin\.com\/in\//i),
    github: link(/github\.com\//i),
    website: links.find((l) => !/linkedin|github|mailto:/i.test(l)) ?? null,
    workAuthorized: prefs.workAuthorized,
    needsSponsorship: prefs.needsSponsorship,
    usPerson: prefs.usPerson,
    willingToRelocate: prefs.willingToRelocate,
    noticePeriod: prefs.noticePeriod,
    minSalary: prefs.minSalary,
  };
}

/** The web links in a Word file (the resume's "LinkedIn", "GitHub" and "Portfolio" words link to them). */
async function hyperlinks(docx: Uint8Array): Promise<string[]> {
  try {
    const zip = await JSZip.loadAsync(docx);
    const rels = (await zip.file("word/_rels/document.xml.rels")?.async("string")) ?? "";
    return [...rels.matchAll(/Target="(https?:\/\/[^"]+)"[^>]*TargetMode="External"|TargetMode="External"[^>]*Target="(https?:\/\/[^"]+)"/g)]
      .map((m) => (m[1] ?? m[2]).replace(/&amp;/g, "&"))
      .filter((u, i, all) => all.indexOf(u) === i);
  } catch {
    return [];
  }
}

/**
 * The salary to ask for: about 15% above the bottom of the ad's range, never under the minimum;
 * the minimum when the ad gives no range. Hourly ranges get an hourly answer.
 */
export function desiredSalary(ad: string, minSalary: number | null): string | null {
  const range = salaryRange(ad);
  if (range?.hourly) {
    const hourlyMin = minSalary ? minSalary / 2080 : 0;
    return `$${Math.max(Math.round(range.low * 1.15), Math.ceil(hourlyMin))} per hour`;
  }
  if (range) return money(Math.max(roundTo(range.low * 1.15, 500), minSalary ?? 0));
  return minSalary ? money(minSalary) : null;
}

function salaryRange(text: string): { low: number; hourly: boolean } | null {
  const amount = String.raw`\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(k|K)?`;
  const re = new RegExp(`${amount}\\s*(?:-|–|—|to)\\s*${amount}(?:\\s*(?:\\/|per|an?)\\s*(hour|hr|year|yr|annum))?`, "g");
  for (const m of text.matchAll(re)) {
    const value = (n: string, k?: string) => parseFloat(n.replace(/,/g, "")) * (k ? 1000 : 1);
    const low = value(m[1], m[2]);
    const high = value(m[3], m[4]);
    if (!(high >= low)) continue;
    const hourly = /hour|hr/i.test(m[5] ?? "") || high < 300;
    if (!hourly && low < 15_000) continue;
    return { low, hourly };
  }
  return null;
}

function roundTo(n: number, step: number) {
  return Math.round(n / step) * step;
}

function money(n: number) {
  return `$${n.toLocaleString("en-US")}`;
}
