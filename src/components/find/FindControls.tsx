"use client";

import { Pencil, Plus, Search } from "lucide-react";
import { useActionState, useCallback, useRef, useState } from "react";
import { addCompany, type FindFormState, searchNow } from "@/app/find/actions";
import { Dialog } from "../Dialog";
import { input, primaryButton, secondaryButton } from "../ui";
import { PreferencesForm, type PreferencesValues } from "./PreferencesForm";

export function SearchNowButton({ running, disabled }: { running: boolean; disabled?: boolean }) {
  const [state, action, pending] = useActionState<FindFormState>(searchNow, { error: null });
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <button type="submit" disabled={pending || running || disabled} className={`${primaryButton} flex items-center gap-1.5`}>
        <Search className={`size-4 ${running ? "animate-pulse" : ""}`} aria-hidden />
        {running ? "Searching…" : pending ? "Starting…" : "Search now"}
      </button>
      {state.error && (
        <p role="alert" className="text-xs text-rose-700 dark:text-rose-400">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function EditPreferencesButton({ initial }: { initial: PreferencesValues }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button onClick={() => setOpen(true)} className={`${secondaryButton} flex items-center gap-1.5`}>
        <Pencil className="size-3.5" aria-hidden /> Edit preferences
      </button>
      <Dialog open={open} onClose={close} title="Job preferences" wide>
        <PreferencesForm initial={initial} onSaved={close} />
      </Dialog>
    </>
  );
}

export function AddCompanyForm() {
  const [state, action, pending] = useActionState<FindFormState, FormData>(async (prev, data) => {
    const result = await addCompany(prev, data);
    if (result.ok) formRef.current?.reset();
    return result;
  }, { error: null });
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form ref={formRef} action={action}>
      <div className="flex gap-2">
        <input
          name="url"
          required
          aria-label="Company jobs page link"
          placeholder="https://jobs.lever.co/company or boards.greenhouse.io/company"
          className={input}
        />
        <button type="submit" disabled={pending} className={`${secondaryButton} flex shrink-0 items-center gap-1.5`}>
          <Plus className="size-3.5" aria-hidden /> {pending ? "Checking…" : "Watch"}
        </button>
      </div>
      {state.error && (
        <p role="alert" className="mt-2 text-sm text-rose-700 dark:text-rose-400">
          {state.error}
        </p>
      )}
    </form>
  );
}
