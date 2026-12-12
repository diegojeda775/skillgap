import { ArrowUpRight, Building2, Check, EyeOff, KanbanSquare, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { AddCompanyForm, EditPreferencesButton, SearchNowButton } from "@/components/find/FindControls";
import { PreferencesForm } from "@/components/find/PreferencesForm";
import { card, deleteIconButton, secondaryButton } from "@/components/ui";
import type { FoundJobStatus } from "@/generated/prisma/enums";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { activeRun, jsearchMonthlyLimit, jsearchUsedThisMonth } from "@/lib/discover/run";
import { apifyEnabled } from "@/lib/discover/sources/apify";
import { ASHBY_BOARDS, GREENHOUSE_BOARDS, LEVER_BOARDS } from "@/lib/discover/sources/greenhouse-boards";
import { metroFor } from "@/lib/discover/sources/metros";
import { yearsCeiling } from "@/lib/discover/types";
import { preferencesFormValues } from "@/lib/discover/values";
import { KEEP_JOBS_DAYS } from "@/lib/discover/schedule";
import { addToTracker, removeCompany, setFoundStatus } from "./actions";

const VIEWS: { id: FoundJobStatus; label: string }[] = [
  { id: "NEW", label: "New" },
  { id: "ADDED", label: "Added" },
  { id: "DISMISSED", label: "Dismissed" },
];

const SOURCE_LABELS = {
  JSEARCH: "Job boards",
  GREENHOUSE: "Greenhouse",
  LEVER: "Lever",
  ASHBY: "Ashby",
  DICE: "Dice",
  WELLFOUND: "Wellfound",
  REMOTE_BOARD: "Remote job board",
  WORKDAY: "Workday",
  GOVJOBS: "governmentjobs.com",
} as const;

export default async function FindPage({ searchParams }: PageProps<"/find">) {
  const user = await requireUser();
  const wanted = String((await searchParams).show ?? "").toUpperCase();
  const show = VIEWS.find((v) => v.id === wanted)?.id ?? "NEW";

  const [{ values, saved }, running, lastRun, companies, counts, found, hasMaster, used, learnedBoards] = await Promise.all([
    preferencesFormValues(user.id),
    activeRun(user.id),
    db.searchRun.findFirst({ where: { userId: user.id, status: { not: "RUNNING" } }, orderBy: { startedAt: "desc" } }),
    db.watchedCompany.findMany({ where: { userId: user.id }, orderBy: { name: "asc" } }),
    db.foundJob.groupBy({ by: ["status"], where: { userId: user.id }, _count: true }),
    db.foundJob.findMany({
      where: { userId: user.id, status: show },
      orderBy: show === "NEW" ? [{ fitScore: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }] : { createdAt: "desc" },
      take: 100,
    }),
    db.resume.count({ where: { userId: user.id, isMaster: true } }).then((n) => n > 0),
    jsearchUsedThisMonth(user.id),
    db.jobBoard.count({ where: { source: "GREENHOUSE", boardToken: { notIn: GREENHOUSE_BOARDS }, failures: { lt: 3 } } }),
  ]);
  const count = (s: FoundJobStatus) => counts.find((c) => c.status === s)?._count ?? 0;
  const hasKey = Boolean(process.env.RAPIDAPI_KEY);
  const hasApify = apifyEnabled();
  const metro = metroFor(values.city);
  const sites = [
    hasKey && "JSearch (LinkedIn, Indeed and more)",
    `Greenhouse (${GREENHOUSE_BOARDS.length + learnedBoards} companies)`,
    `Lever and Ashby (${LEVER_BOARDS.length + ASHBY_BOARDS.length})`,
    hasApify && "Dice",
    hasApify && "Wellfound",
    values.remote && "Himalayas, Jobicy, RemoteOK, We Work Remotely, Remote First Jobs, Jobspresso",
    metro && `${metro.name} employers on Workday (${metro.workday.length})`,
    metro && values.onsite && `${metro.name}-area government jobs`,
  ].filter(Boolean);

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-24">
      {running && <AutoRefresh intervalMs={4000} />}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Find jobs</h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Searches job sites for your titles, scores each ad against your master resume, and puts the best fits in
            your tracker&apos;s Found column.
          </p>
        </div>
        {saved && <SearchNowButton running={Boolean(running)} />}
      </div>

      {!saved ? (
        <section className={card}>
          <h2 className="font-medium">Set up your search</h2>
          <p className="mb-4 mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Tell it what you&apos;re looking for. These are suggestions; change anything. You can edit them later here
            or on your Profile.
          </p>
          <PreferencesForm initial={values} submitLabel="Save & start searching" />
        </section>
      ) : (
        <>
          <section className={`${card} flex flex-wrap items-start justify-between gap-4`}>
            <div className="min-w-0 space-y-1 text-sm">
              <p className="font-medium">{values.areas.map((a) => a.name).join(" · ")}</p>
              <p className="text-neutral-600 dark:text-neutral-400">
                {values.experienceYears} yr{values.experienceYears === 1 ? "" : "s"} experience · ads up to {yearsCeiling(values)} yrs ·{" "}
                {[values.remote && "Remote (US)", values.onsite && values.city && `${values.city} ${values.radiusMiles ?? 25} mi`].filter(Boolean).join(" + ")}
                {values.minSalary ? ` · $${Math.round(values.minSalary / 1000)}k+` : ""}
              </p>
              <p className="text-xs text-neutral-500">
                Auto-adds fits of {values.autoAddScore}+ · {values.autoSearch ? "searches twice a day" : "auto search off"} · jobs posted in the past 24 hours · results and unapplied saved jobs are deleted after {KEEP_JOBS_DAYS} days
                {hasKey && ` · ${Math.max(0, jsearchMonthlyLimit() - used)} JSearch searches left this month`}
              </p>
              <p className="text-xs text-neutral-500">Searching {sites.join(" · ")}</p>
              <RunStatus running={Boolean(running)} lastRun={lastRun} />
            </div>
            <EditPreferencesButton initial={values} />
          </section>

          {!hasMaster && (
            <Notice>
              Upload your master resume on your <Link href="/profile" className="underline">Profile</Link> to get fit scores. Without
              it, found jobs aren&apos;t scored or added automatically.
            </Notice>
          )}
          {(!hasKey || !hasApify) && (
            <Notice>
              {!hasKey && (
                <>
                  To search LinkedIn, Indeed and other boards, add a free JSearch key from RapidAPI as <code>RAPIDAPI_KEY</code>.{" "}
                </>
              )}
              {!hasApify && (
                <>
                  To search Dice and Wellfound, add an Apify token (the free plan is enough) as <code>APIFY_TOKEN</code>.{" "}
                </>
              )}
              Put it in <code>.env</code> and restart the app.
            </Notice>
          )}

          <section className={card}>
            <h2 className="flex items-center gap-2 font-medium">
              <Building2 className="size-4 text-neutral-400" aria-hidden /> Companies to watch
            </h2>
            <p className="mb-3 mt-1 text-sm text-neutral-600 dark:text-neutral-400">
              Optional: companies whose every open job is checked on each search, on top of the sites above. Works with
              companies hiring through Greenhouse, Lever or Ashby.
            </p>
            <AddCompanyForm />
            {companies.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-2">
                {companies.map((c) => (
                  <li key={c.id} className="flex items-center gap-1 rounded-full border border-neutral-200 py-0.5 pl-3 pr-1 text-sm dark:border-neutral-700">
                    {c.name}
                    <span className="text-xs text-neutral-400">{SOURCE_LABELS[c.source]}</span>
                    <form action={removeCompany.bind(null, c.id)}>
                      <button aria-label={`Stop watching ${c.name}`} className="rounded-full p-1 text-neutral-400 hover:bg-neutral-100 hover:text-rose-600 dark:hover:bg-neutral-800">
                        <Trash2 className="size-3.5" aria-hidden />
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <nav className="flex gap-1" aria-label="Found jobs">
                {VIEWS.map((v) => (
                  <Link
                    key={v.id}
                    href={v.id === "NEW" ? "/find" : `/find?show=${v.id.toLowerCase()}`}
                    className={`rounded-md px-2.5 py-1.5 text-sm ${
                      show === v.id ? "bg-neutral-100 font-medium dark:bg-neutral-800" : "text-neutral-600 hover:bg-neutral-50 dark:text-neutral-400 dark:hover:bg-neutral-800/60"
                    }`}
                  >
                    {v.label} <span className="text-neutral-400">{count(v.id)}</span>
                  </Link>
                ))}
              </nav>
              <Link href="/jobs" className="flex items-center gap-1.5 text-sm text-neutral-600 hover:underline dark:text-neutral-400">
                <KanbanSquare className="size-4" aria-hidden /> Open tracker
              </Link>
            </div>

            {found.length === 0 ? (
              <p className={`${card} text-sm text-neutral-500`}>
                {show === "NEW"
                  ? running
                    ? "Searching… results appear here as soon as it finishes."
                    : "No new jobs. Run a search, or check Added for the ones already on your tracker."
                  : `No ${show === "ADDED" ? "added" : "dismissed"} jobs yet.`}
              </p>
            ) : (
              <ul className="space-y-3">
                {found.map((f) => (
                  <li key={f.id} className={card}>
                    <div className="flex items-start gap-4">
                      <FitBadge score={f.fitScore} />
                      <div className="min-w-0 flex-1">
                        <h3 className="font-medium">{f.title}</h3>
                        <p className="text-sm text-neutral-600 dark:text-neutral-400">
                          {[f.company, f.location || (f.isRemote ? "Remote" : null), f.salary].filter(Boolean).join(" · ")}
                        </p>
                        {f.fitReason && <p className="mt-2 text-sm">{f.fitReason}</p>}
                        <p className="mt-2 text-xs text-neutral-500">
                          {[
                            f.area,
                            f.yearsRequired !== null && `${f.yearsRequired}+ yrs asked`,
                            f.publisher && f.source !== "WORKDAY" ? `via ${f.publisher}` : SOURCE_LABELS[f.source],
                            f.postedAt && `posted ${f.postedAt.toLocaleDateString()}`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap justify-end gap-2">
                      {f.url && (
                        <a href={f.url} target="_blank" rel="noreferrer" className={`${secondaryButton} flex items-center gap-1.5`}>
                          <ArrowUpRight className="size-3.5" aria-hidden /> Open ad
                        </a>
                      )}
                      {f.status === "ADDED" && f.jobId && (
                        <Link href={`/jobs/${f.jobId}`} className={`${secondaryButton} flex items-center gap-1.5`}>
                          <KanbanSquare className="size-3.5" aria-hidden /> View in tracker
                        </Link>
                      )}
                      {f.status === "NEW" && (
                        <form action={setFoundStatus.bind(null, f.id, "DISMISSED")}>
                          <button className={`${deleteIconButton} gap-1.5 px-3`}>
                            <EyeOff className="size-3.5" aria-hidden /> Dismiss
                          </button>
                        </form>
                      )}
                      {f.status === "DISMISSED" && (
                        <form action={setFoundStatus.bind(null, f.id, "NEW")}>
                          <button className={`${secondaryButton} flex items-center gap-1.5`}>
                            <RotateCcw className="size-3.5" aria-hidden /> Restore
                          </button>
                        </form>
                      )}
                      {f.status !== "ADDED" && (
                        <form action={addToTracker.bind(null, f.id)}>
                          <button className={`${secondaryButton} flex items-center gap-1.5`}>
                            <Check className="size-3.5" aria-hidden /> Add to tracker
                          </button>
                        </form>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function RunStatus({
  running,
  lastRun,
}: {
  running: boolean;
  lastRun: { status: string; finishedAt: Date | null; startedAt: Date; kept: number; added: number; error: string | null; warnings: string[] } | null;
}) {
  if (running) return <p className="text-xs text-sky-700 dark:text-sky-400">Searching now…</p>;
  if (!lastRun) return <p className="text-xs text-neutral-500">No searches yet.</p>;
  const when = (lastRun.finishedAt ?? lastRun.startedAt).toLocaleString();
  if (lastRun.status === "FAILED") {
    return <p className="text-xs text-rose-700 dark:text-rose-400">Last search failed ({when}): {lastRun.error}</p>;
  }
  return (
    <div className="text-xs text-neutral-500">
      <p>
        Last search {when}: {lastRun.kept} new match{lastRun.kept === 1 ? "" : "es"}, {lastRun.added} added to the tracker.
      </p>
      {lastRun.warnings.map((w) => (
        <p key={w} className="text-amber-700 dark:text-amber-400">
          {w}
        </p>
      ))}
    </div>
  );
}

function FitBadge({ score }: { score: number | null }) {
  const tone =
    score === null
      ? "bg-neutral-100 text-neutral-500 dark:bg-neutral-800"
      : score >= 75
        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
        : score >= 55
          ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
          : "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300";
  return (
    <div className={`flex size-12 shrink-0 flex-col items-center justify-center rounded-lg ${tone}`} title="Fit with your experience">
      <span className="text-base font-semibold leading-none">{score ?? "–"}</span>
      <span className="text-[10px] uppercase tracking-wide">fit</span>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">{children}</p>;
}
