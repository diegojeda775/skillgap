import "server-only";
import { after } from "next/server";
import type { ContactKind } from "@/generated/prisma/enums";
import { companyName, nameWords, webSearch, type SearchResult } from "@/lib/discover/sources/careers";
import { db } from "@/lib/db";

/** The follow-up reminder is set this many days after applying. */
export const FOLLOW_UP_DAYS = 7;
export const FOLLOW_UP_ACTION = "Follow up on your application";

const MAX_PROFILES = 4;
const MAX_EMAILS = 3;

interface Contact {
  kind: ContactKind;
  value: string;
  name?: string | null;
  role?: string | null;
  source: string;
}

interface JobForFollowUp {
  id: string;
  company: string | null;
  description: string;
  nextAction: string | null;
}

/**
 * Sets a reminder to follow up in FOLLOW_UP_DAYS (unless the job already has a next step). When
 * the job was moved to Applied, the first time it also searches for people to follow up with; a
 * job added as already applied gets only the reminder.
 */
export async function startFollowUp(
  job: JobForFollowUp & { contactSearch: string | null },
  { searchContacts = true }: { searchContacts?: boolean } = {},
) {
  const remind = !job.nextAction;
  const search = searchContacts && !job.contactSearch;
  if (!remind && !search) return;
  await db.job.update({
    where: { id: job.id },
    data: {
      ...(remind && { nextAction: FOLLOW_UP_ACTION, nextActionAt: followUpDate() }),
      ...(search && { contactSearch: "SEARCHING" }),
    },
  });
  if (search) runInBackground(() => findContacts(job.id));
}

/** "Search again" on the job page. */
export async function restartContactSearch(jobId: string) {
  await db.job.update({ where: { id: jobId }, data: { contactSearch: "SEARCHING" } });
  runInBackground(() => findContacts(jobId));
}

/** Retries searches web search was down for, a few each hourly check, oldest first. */
export async function retryUnavailableContactSearches(max = 3) {
  const jobs = await db.job.findMany({
    where: { contactSearch: "UNAVAILABLE" },
    orderBy: { contactSearchAt: "asc" },
    take: max,
    select: { id: true },
  });
  for (const [i, job] of jobs.entries()) {
    // Spaced out, so the retries don't get search suspended again.
    if (i) await new Promise((resolve) => setTimeout(resolve, 30_000));
    await findContacts(job.id);
    if ((await db.job.findUnique({ where: { id: job.id }, select: { contactSearch: true } }))?.contactSearch === "UNAVAILABLE") break;
  }
}

function runInBackground(task: () => Promise<void>) {
  try {
    // After the response is sent; the job page polls while the search runs.
    after(task);
  } catch {
    // Outside a request: just start it; the server keeps running.
    void task();
  }
}

/** Noon UTC, FOLLOW_UP_DAYS from now, as the job page's date picker stores dates. */
function followUpDate() {
  const day = new Date(Date.now() + FOLLOW_UP_DAYS * 24 * 60 * 60 * 1000);
  return new Date(`${day.toISOString().slice(0, 10)}T12:00:00Z`);
}

/** Looks in the job ad, then on the web, and saves what it finds. Never throws. */
export async function findContacts(jobId: string) {
  let status: "DONE" | "UNAVAILABLE" = "DONE";
  try {
    const job = await db.job.findUnique({ where: { id: jobId }, select: { id: true, company: true, description: true } });
    if (!job) return;
    const web = job.company ? await fromWeb(job.company) : { contacts: [], companyPage: null, unavailable: false };
    const contacts = [...fromAd(job.description), ...web.contacts];
    if (contacts.length) {
      await db.jobContact.createMany({ data: contacts.map((c) => ({ ...c, jobId })), skipDuplicates: true });
    }
    if (web.companyPage) await db.job.update({ where: { id: jobId }, data: { companyLinkedIn: web.companyPage } });
    status = web.unavailable ? "UNAVAILABLE" : "DONE";
  } catch (error) {
    console.error(`Follow-up contact search for job ${jobId} failed`, error);
  } finally {
    await db.job.updateMany({ where: { id: jobId }, data: { contactSearch: status, contactSearchAt: new Date() } }).catch(() => {});
  }
}

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const LINKEDIN_PROFILE = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[a-z0-9_%-]+\/?/gi;
// Addresses for other things than applications: accommodations, privacy, scam reports, payroll…
const NOT_FOR_FOLLOW_UP =
  /^(no-?reply|do-?not-?reply|donotreply|privacy|legal|ada|benefits|payroll|security|abuse|fraud|unsubscribe|support|help|info|sales|press|media|marketing|billing|webmaster)\b|eeo|accommodat|compliance|privacy|unsubscribe/i;
const RECRUITING_EMAIL = /^(careers?|jobs?|recruit|recruiting|recruitment|recruiter|talent|hiring|hr|people|apply|applications?|staffing)/i;

/** Email addresses and LinkedIn profiles written in the job ad, often the recruiter's. */
export function fromAd(text: string): Contact[] {
  const contacts: Contact[] = [];
  for (const email of new Set((text.match(EMAIL) ?? []).map((e) => e.toLowerCase().replace(/\.$/, "")))) {
    const local = email.split("@")[0];
    if (NOT_FOR_FOLLOW_UP.test(local) || /\.(png|jpe?g|gif|svg|webp)$/.test(email)) continue;
    contacts.push({ kind: "EMAIL", value: email, role: emailRole(local), source: "Job ad" });
  }
  for (const url of new Set((text.match(LINKEDIN_PROFILE) ?? []).map(cleanProfileUrl))) {
    contacts.push({ kind: "LINKEDIN", value: url, source: "Job ad" });
  }
  return contacts;
}

/**
 * Recruiters at the company on LinkedIn, recruiting email addresses the company publishes, and the
 * company's LinkedIn page, from web search results. Profiles must name the company and a recruiting role.
 */
export async function fromWeb(company: string): Promise<{ contacts: Contact[]; companyPage: string | null; unavailable: boolean }> {
  const name = companyName(company);
  const words = nameWords(company);
  if (!words.length) return { contacts: [], companyPage: null, unavailable: false };

  const [recruiters, talent, emails] = await Promise.all([
    webSearch(`"${name}" recruiter linkedin`),
    webSearch(`"${name}" "talent acquisition" linkedin`),
    webSearch(`"${name}" careers recruiting email`),
  ]);
  // Every search failed: search is down, not empty.
  if (!recruiters && !talent && !emails) return { contacts: [], companyPage: null, unavailable: true };

  const profiles = new Map<string, Contact>();
  for (const r of [...(recruiters ?? []), ...(talent ?? [])]) {
    const profile = recruiterProfile(r, words);
    if (profile && !profiles.has(profile.value)) profiles.set(profile.value, profile);
  }

  const found = new Map<string, Contact>();
  for (const r of emails ?? []) {
    for (const email of `${r.title ?? ""} ${r.content ?? ""}`.match(EMAIL) ?? []) {
      const value = email.toLowerCase().replace(/\.$/, "");
      const [local, domain] = value.split("@");
      // The company's own address for applications, not someone's personal one or another company's.
      if (!RECRUITING_EMAIL.test(local) || NOT_FOR_FOLLOW_UP.test(local) || !mentionsCompany(domain, words)) continue;
      found.set(value, { kind: "EMAIL", value, role: emailRole(local), source: "Web search" });
    }
  }

  // The recruiter searches usually turn up the company's page too; search for it only when they don't.
  const companyPage =
    companyPageIn([...(recruiters ?? []), ...(talent ?? [])], words) ?? companyPageIn((await webSearch(`"${name}" linkedin company`)) ?? [], words);

  return {
    contacts: [...[...profiles.values()].slice(0, MAX_PROFILES), ...[...found.values()].slice(0, MAX_EMAILS)],
    companyPage,
    unavailable: false,
  };
}

/** The company's own LinkedIn page among the results: "Slate Auto | LinkedIn" at linkedin.com/company/slate-auto. */
function companyPageIn(results: SearchResult[], companyWords: string[]): string | null {
  for (const r of results) {
    const slug = r.url?.match(/^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/([^/?#]+)/i)?.[1];
    if (!slug) continue;
    const pageName = (r.title ?? "").split(/\s*[|:·]\s*/)[0];
    if (onlyCompany(pageName, companyWords) || onlyCompany(decodeURIComponent(slug), companyWords)) {
      return `https://www.linkedin.com/company/${slug.toLowerCase()}`;
    }
  }
  return null;
}

/** "Jane Doe - Technical Recruiter - Acme | LinkedIn" → Jane Doe, Technical Recruiter. */
function recruiterProfile(r: SearchResult, companyWords: string[]): Contact | null {
  if (!r.url || !/^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\//i.test(r.url)) return null;
  const title = (r.title ?? "").replace(/\s*[|·]\s*LinkedIn.*$/i, "").trim();
  const about = `${title} ${r.content ?? ""}`;
  if (!mentionsCompany(about, companyWords)) return null;
  if (!/\b(recruit\w*|talent|sourcer|hiring|people partner|human resources|hr\b)/i.test(about)) return null;

  const [person, ...rest] = title.split(/\s+[-–—]\s+/);
  // A headline that's only the company's name says nothing about the role.
  const role = rest.find((p) => /recruit|talent|sourc|hiring|people|human|hr\b/i.test(p)) ?? rest.find((p) => !onlyCompany(p, companyWords)) ?? null;
  return { kind: "LINKEDIN", value: cleanProfileUrl(r.url), name: person?.trim() || null, role: role?.trim() || null, source: "Web search" };
}

function onlyCompany(text: string, companyWords: string[]) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/(inc|llc|corp|co)$/, "") === companyWords.join("");
}

function mentionsCompany(text: string, companyWords: string[]) {
  const flat = text.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return flat.includes(companyWords.join(""));
}

function emailRole(local: string) {
  return RECRUITING_EMAIL.test(local) ? "Recruiting email" : null;
}

/** One form per profile, so the same person found twice is saved once. */
function cleanProfileUrl(url: string) {
  const u = new URL(url);
  return `https://www.linkedin.com${u.pathname.replace(/\/$/, "").toLowerCase()}`;
}
