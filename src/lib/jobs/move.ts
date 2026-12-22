import "server-only";
import type { JobOutcome, JobStage } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { startFollowUp } from "./follow-up";

/** Moves a job to a stage and position; on a move to Applied, starts the follow-up. */
export async function applyMove(
  job: {
    id: string;
    stage: JobStage;
    appliedAt: Date | null;
    outcome: JobOutcome | null;
    company: string | null;
    description: string;
    nextAction: string | null;
    contactSearch: string | null;
  },
  stage: JobStage,
  position: number,
) {
  const stageChanged = job.stage !== stage;
  await db.job.update({
    where: { id: job.id },
    data: {
      stage,
      position,
      ...(stageChanged && {
        stageChangedAt: new Date(),
        outcome: stage === "CLOSED" ? job.outcome : null,
        appliedAt: job.appliedAt ?? (stage === "APPLIED" ? new Date() : null),
        events: { create: { from: job.stage, to: stage } },
      }),
    },
  });
  // A reminder to follow up in a week, and people to follow up with.
  if (stageChanged && stage === "APPLIED") await startFollowUp(job);
}
