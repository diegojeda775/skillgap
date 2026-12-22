import { applyGate } from "@/lib/discover/sources/careers";

export type Site = "Greenhouse" | "Lever" | "Ashby" | "Workable";

export interface ApplicationForm {
  site: Site;
  /** The page with the application form. */
  formUrl: string;
}

/** Sites where applying needs an account with each company. */
const ACCOUNT_SITES = ["myworkdayjobs.com", "myworkdaysite.com", "paylocity.com", "icims.com", "taleo.net", "oraclecloud.com", "successfactors.com", "ultipro.com", "ukg.net", "adp.com", "dayforcehcm.com"];

/** The application form for a job link, on a site the app can apply on, or null. */
export function applicationForm(url: string | null): ApplicationForm | null {
  const u = parse(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean);

  // job-boards.greenhouse.io/{board}/jobs/{id}, boards.greenhouse.io/{board}/jobs/{id}, and the EU boards.
  if (/^(job-boards|boards)(\.eu)?\.greenhouse\.io$/.test(host)) {
    if (parts[0] === "embed" && u.searchParams.get("for") && u.searchParams.get("token")) {
      return { site: "Greenhouse", formUrl: `https://${greenhouseHost(host)}/${u.searchParams.get("for")}/jobs/${u.searchParams.get("token")}` };
    }
    const at = parts.indexOf("jobs");
    if (at === 1 && /^\d+$/.test(parts[2] ?? "")) return { site: "Greenhouse", formUrl: `https://${greenhouseHost(host)}/${parts[0]}/jobs/${parts[2]}` };
  }
  // jobs.lever.co/{company}/{id}(/apply)
  if (/^jobs(\.eu)?\.lever\.co$/.test(host) && parts.length >= 2 && isUuid(parts[1])) {
    return { site: "Lever", formUrl: `https://${host}/${parts[0]}/${parts[1]}/apply` };
  }
  // jobs.ashbyhq.com/{company}/{id}(/application)
  if (host === "jobs.ashbyhq.com" && parts.length >= 2 && isUuid(parts[1])) {
    return { site: "Ashby", formUrl: `https://jobs.ashbyhq.com/${parts[0]}/${parts[1]}/application` };
  }
  // apply.workable.com/{account}/j/{code}(/apply)
  if (host === "apply.workable.com" && parts[1] === "j" && parts[2]) {
    return { site: "Workable", formUrl: `https://apply.workable.com/${parts[0]}/j/${parts[2]}/apply/` };
  }
  return null;
}

/** Why the app can't apply through this link: shown on the job page. */
export function whyNotApplicable(url: string | null): string {
  const u = parse(url);
  if (!u) return "The job has no link to apply through.";
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const gate = applyGate(u.href);
  if (gate === "paid") return `${host} charges to apply. Look for the job on the company's own careers site.`;
  if (gate === "signup") return `${host} needs you to sign in to apply.`;
  if (ACCOUNT_SITES.some((d) => host === d || host.endsWith(`.${d}`))) return `${host} needs an account with the company to apply.`;
  return `The app can apply on Greenhouse, Lever, Ashby and Workable job pages; this job is on ${host}.`;
}

function greenhouseHost(host: string) {
  return host.includes(".eu.") ? "job-boards.eu.greenhouse.io" : "job-boards.greenhouse.io";
}

function isUuid(s: string | undefined) {
  return !!s && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

function parse(url: string | null) {
  if (!url) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
