"use client";

import { Plus, X } from "lucide-react";
import { type ReactNode, useActionState, useEffect, useRef, useState } from "react";
import { type FindFormState, savePreferences } from "@/app/find/actions";
import type { Area } from "@/lib/discover/types";
import { input, primaryButton, secondaryButton } from "../ui";

export interface PreferencesValues {
  experienceYears: number;
  areas: Area[];
  maxYearsRequired: number | null;
  remote: boolean;
  onsite: boolean;
  city: string | null;
  radiusMiles: number | null;
  minSalary: number | null;
  excludeWords: string[];
  autoAddScore: number;
  autoSearch: boolean;
}

/** Job-search preferences, used on the Profile page and in the Find tab's dialog. */
export function PreferencesForm({ initial, onSaved, submitLabel = "Save preferences" }: { initial: PreferencesValues; onSaved?: () => void; submitLabel?: string }) {
  const [state, action, pending] = useActionState<FindFormState, FormData>(savePreferences, { error: null });
  const [areas, setAreas] = useState<Area[]>(initial.areas.length ? initial.areas : [{ name: "", titles: [] }]);
  const [onsite, setOnsite] = useState(initial.onsite);
  const [score, setScore] = useState(initial.autoAddScore);
  const handled = useRef(state);

  useEffect(() => {
    if (state !== handled.current && state.ok) onSaved?.();
    handled.current = state;
  }, [state, onSaved]);

  const update = (i: number, area: Area) => setAreas((all) => all.map((a, j) => (j === i ? area : a)));

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="areas" value={JSON.stringify(areas.filter((a) => a.name.trim() && a.titles.length))} />

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Years of experience">
          <input name="experienceYears" type="number" min={0} max={50} defaultValue={initial.experienceYears} className={input} required />
        </Field>
        <Field label="Skip ads asking for more than" hint="Years. Blank = your experience + 2">
          <input name="maxYearsRequired" type="number" min={0} max={50} defaultValue={initial.maxYearsRequired ?? ""} className={input} />
        </Field>
      </div>

      <fieldset>
        <legend className="mb-1 text-sm font-medium">Areas you want</legend>
        <p className="mb-3 text-xs text-neutral-500">Each area is searched with its job titles. Press Enter or comma to add a title.</p>
        <div className="space-y-3">
          {areas.map((area, i) => (
            <div key={i} className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
              <div className="flex gap-2">
                <input
                  aria-label="Area name"
                  placeholder="Area, e.g. IT support"
                  value={area.name}
                  onChange={(e) => update(i, { ...area, name: e.target.value })}
                  className={input}
                  maxLength={60}
                />
                {areas.length > 1 && (
                  <button type="button" onClick={() => setAreas((all) => all.filter((_, j) => j !== i))} aria-label={`Remove ${area.name || "area"}`} className={secondaryButton}>
                    <X className="size-4" aria-hidden />
                  </button>
                )}
              </div>
              <TitleChips titles={area.titles} onChange={(titles) => update(i, { ...area, titles })} />
            </div>
          ))}
        </div>
        {areas.length < 6 && (
          <button type="button" onClick={() => setAreas((all) => [...all, { name: "", titles: [] }])} className={`${secondaryButton} mt-3 flex items-center gap-1.5`}>
            <Plus className="size-3.5" aria-hidden /> Add area
          </button>
        )}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-medium">Where</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="remote" defaultChecked={initial.remote} /> Remote (US)
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="onsite" checked={onsite} onChange={(e) => setOnsite(e.target.checked)} /> On-site or hybrid near
        </label>
        {onsite && (
          <div className="grid gap-3 pl-6 sm:grid-cols-[1fr_8rem]">
            <input name="city" placeholder="City, e.g. Los Angeles, CA" defaultValue={initial.city ?? ""} aria-label="City" className={input} required />
            <input name="radiusMiles" type="number" min={1} max={200} defaultValue={initial.radiusMiles ?? 25} aria-label="Radius in miles" className={input} />
          </div>
        )}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Minimum salary" hint="Yearly, e.g. 60000. Ads without pay are kept">
          <input name="minSalary" inputMode="numeric" defaultValue={initial.minSalary ?? ""} className={input} />
        </Field>
        <Field label="Skip ads mentioning" hint="Comma-separated, e.g. clearance, commission">
          <input name="excludeWords" defaultValue={initial.excludeWords.join(", ")} className={input} />
        </Field>
      </div>

      <Field label={`Add to tracker automatically at a fit of ${score} or more`} hint="Lower adds more jobs; the rest wait in Find jobs">
        <input name="autoAddScore" type="range" min={50} max={100} step={5} value={score} onChange={(e) => setScore(Number(e.target.value))} className="w-full accent-neutral-900 dark:accent-white" />
      </Field>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="autoSearch" defaultChecked={initial.autoSearch} /> Search twice a day automatically
      </label>

      {state.error && (
        <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-300">
          {state.error}
        </p>
      )}
      {state.ok && state.message && <p className="text-sm text-emerald-700 dark:text-emerald-400">{state.message}</p>}

      <div className="flex justify-end">
        <button type="submit" disabled={pending} className={primaryButton}>
          {pending ? "Saving…" : submitLabel}
        </button>
      </div>
    </form>
  );
}

function TitleChips({ titles, onChange }: { titles: string[]; onChange: (titles: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const parts = draft.split(",").map((t) => t.trim()).filter(Boolean);
    const next = [...titles];
    for (const p of parts) if (!next.some((t) => t.toLowerCase() === p.toLowerCase()) && next.length < 6) next.push(p.slice(0, 80));
    onChange(next);
    setDraft("");
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {titles.map((t) => (
        <span key={t} className="flex items-center gap-1 rounded-full bg-neutral-100 py-0.5 pl-2.5 pr-1 text-xs dark:bg-neutral-800">
          {t}
          <button type="button" onClick={() => onChange(titles.filter((x) => x !== t))} aria-label={`Remove ${t}`} className="rounded-full p-0.5 hover:bg-neutral-200 dark:hover:bg-neutral-700">
            <X className="size-3" aria-hidden />
          </button>
        </span>
      ))}
      {titles.length < 6 && (
        <input
          aria-label="Add a job title"
          placeholder={titles.length ? "Add title" : "Job titles, e.g. Help Desk Analyst"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
          className="min-w-40 flex-1 bg-transparent px-1 py-1 text-sm outline-none"
        />
      )}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}
