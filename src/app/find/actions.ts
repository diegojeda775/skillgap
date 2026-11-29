"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { addFoundJob, beginSearch, refilterNew, runSearch } from "@/lib/discover/run";
import { boardFromUrl, boardName } from "@/lib/discover/sources/boards";
import { parseAreas, toPreferences } from "@/lib/discover/types";
import { UserInputError } from "@/lib/errors";

export type FindFormState = { error: string | null; ok?: boolean; message?: string };

const MANUAL_RUNS_PER_DAY = 10;
const MAX_COMPANIES = 40;

export async function savePreferences(_prev: FindFormState, formData: FormData): Promise<FindFormState> {
  const user = await requireUser();

  let areas;
  try {
    areas = parseAreas(JSON.parse(String(formData.get("areas") ?? "[]")));
  } catch {
    return { error: "Couldn't read the areas. Try again." };
  }
  if (!areas.length) return { error: "Add at least one area with a job title, e.g. \"IT support\" with \"Help Desk Analyst\"." };

  const remote = formData.get("remote") === "on";
  const onsite = formData.get("onsite") === "on";
  const city = text(formData, "city");
  if (!remote && !onsite) return { error: "Choose remote, on-site/hybrid, or both." };
  if (onsite && !city) return { error: "Add the city to search near for on-site and hybrid jobs." };

  const data = {
    experienceYears: int(formData, "experienceYears", 0, 50) ?? 0,
    areas: areas as unknown as Prisma.InputJsonArray,
    maxYearsRequired: int(formData, "maxYearsRequired", 0, 50),
    remote,
    onsite,
    city: city?.slice(0, 100) ?? null,
    radiusMiles: onsite ? (int(formData, "radiusMiles", 1, 200) ?? 25) : null,
    minSalary: int(formData, "minSalary", 0, 2_000_000),
    excludeWords: (text(formData, "excludeWords") ?? "")
      .split(",")
      .map((w) => w.trim())
      .filter(Boolean)
      .slice(0, 30)
      .map((w) => w.slice(0, 50)),
    autoAddScore: int(formData, "autoAddScore", 50, 100) ?? 75,
    autoSearch: formData.get("autoSearch") === "on",
  };

  const row = await db.jobPreferences.upsert({
    where: { userId: user.id },
    create: { userId: user.id, ...data },
    update: data,
  });
  const dropped = await refilterNew(user.id, toPreferences(row));

  revalidatePath("/find");
  revalidatePath("/profile");
  return {
    error: null,
    ok: true,
    message: dropped ? `Saved. ${dropped} found job${dropped === 1 ? "" : "s"} no longer matching were removed.` : "Saved.",
  };
}

export async function searchNow(): Promise<FindFormState> {
  const user = await requireUser();
  const prefs = await db.jobPreferences.findUnique({ where: { userId: user.id } });
  if (!prefs || !parseAreas(prefs.areas).length) return { error: "Set your job preferences first." };

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recent = await db.searchRun.count({ where: { userId: user.id, startedAt: { gte: since } } });
  if (recent >= MANUAL_RUNS_PER_DAY) return { error: `You've searched ${MANUAL_RUNS_PER_DAY} times today. Try again tomorrow.` };

  const runId = await beginSearch(user.id);
  if (!runId) return { error: "A search is already running." };
  after(() => runSearch(runId));
  revalidatePath("/find");
  return { error: null, ok: true };
}

export async function addCompany(_prev: FindFormState, formData: FormData): Promise<FindFormState> {
  const user = await requireUser();
  const board = boardFromUrl(text(formData, "url") ?? "");
  if (!board) {
    return { error: "Paste a link to the company's jobs page on Greenhouse, Lever or Ashby (e.g. https://jobs.lever.co/company)." };
  }
  if ((await db.watchedCompany.count({ where: { userId: user.id } })) >= MAX_COMPANIES) {
    return { error: `You can watch up to ${MAX_COMPANIES} companies.` };
  }

  try {
    const name = await boardName(board);
    await db.watchedCompany.upsert({
      where: { userId_source_boardToken: { userId: user.id, ...board } },
      create: { userId: user.id, name, ...board },
      update: {},
    });
  } catch (error) {
    if (error instanceof UserInputError) return { error: error.message };
    throw error;
  }
  revalidatePath("/find");
  return { error: null, ok: true };
}

export async function removeCompany(id: string) {
  const user = await requireUser();
  await db.watchedCompany.deleteMany({ where: { id, userId: user.id } });
  revalidatePath("/find");
}

export async function addToTracker(foundJobId: string) {
  const user = await requireUser();
  const found = await db.foundJob.findFirst({ where: { id: foundJobId, userId: user.id, status: { not: "ADDED" } } });
  if (!found) return;
  await addFoundJob(found);
  revalidatePath("/find");
  revalidatePath("/jobs");
}

export async function setFoundStatus(foundJobId: string, status: "NEW" | "DISMISSED") {
  const user = await requireUser();
  await db.foundJob.updateMany({ where: { id: foundJobId, userId: user.id, status: { not: "ADDED" } }, data: { status } });
  revalidatePath("/find");
}

function text(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function int(formData: FormData, key: string, min: number, max: number) {
  const raw = text(formData, key);
  if (raw === null) return null;
  const n = Math.round(Number(raw.replace(/[$,\s]/g, "").replace(/k$/i, "000")));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
}
