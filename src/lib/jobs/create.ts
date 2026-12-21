import "server-only";
import type { JobStage } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { UserInputError } from "@/lib/errors";
import { startJobAnalysis } from "@/lib/tailor/job-analysis";
import { startFollowUp } from "./follow-up";

export const POSITION_GAP = 1024;
export const MIN_AD_CHARS = 200;

export interface NewJob {
  userId: string;
  title: string;
  company: string | null;
  location: string | null;
  url: string | null;
  description: string;
  stage: JobStage;
  salary?: string | null;
}

/**
 * Adds a job to the top of its tracker column and, when there's a master resume and a full ad,
 * starts the keywords-and-gaps analysis so it's ready when the job is opened.
 */
export async function createJobRecord(input: NewJob) {
  const { stage, userId } = input;
  const job = await db.job.create({
    data: {
      ...input,
      salary: input.salary ?? null,
      position: (await topPosition(userId, stage)) - POSITION_GAP,
      appliedAt: stage === "APPLIED" ? new Date() : null,
      events: { create: { to: stage } },
    },
  });

  // Added as already applied: a reminder to follow up in a week. Contacts are searched for only
  // when a job is moved to Applied.
  if (stage === "APPLIED") await startFollowUp(job, { searchContacts: false });

  const master = await masterResumeId(userId);
  if (master && input.description.length >= MIN_AD_CHARS) {
    try {
      await startJobAnalysis(job, master);
    } catch (error) {
      // Over the daily limit: the job page offers to analyze later.
      if (!(error instanceof UserInputError)) throw error;
    }
  }
  return job;
}

export async function masterResumeId(userId: string) {
  const master = await db.resume.findFirst({ where: { userId, isMaster: true }, select: { id: true } });
  return master?.id ?? null;
}

export async function topPosition(userId: string, stage: JobStage) {
  const first = await db.job.findFirst({
    where: { userId, stage },
    orderBy: { position: "asc" },
    select: { position: true },
  });
  return first?.position ?? POSITION_GAP;
}
