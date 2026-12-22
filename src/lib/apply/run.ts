import "server-only";
import { letterDocx } from "@/lib/cover-letter/docx";
import { db } from "@/lib/db";
import { DOCX_MIME } from "@/lib/ingest/resume";
import { POSITION_GAP, topPosition } from "@/lib/jobs/create";
import { applyMove } from "@/lib/jobs/move";
import { docxToPdf } from "@/lib/resume/pdf";
import { headlineTitle } from "@/lib/tailor/headline";
import { applicantFrom, desiredSalary } from "./applicant";
import { fillAndSubmit, type FormInput } from "./browser";
import { applicationForm, whyNotApplicable } from "./sites";

/** Stages a job can be applied to from: not yet applied. */
const BEFORE_APPLYING = ["FOUND", "SAVED", "OUTREACH"] as const;
const NOTICE_DAYS = 14;

/** One application at a time: each is a browser on the server. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * After a tailored resume is made for a job: if applying automatically is on and the job isn't
 * applied to yet, sends the application in the background. Jobs on sites the app can't apply on
 * get a note saying why. `manual`: the job page's "Apply for me" or "Try again", whether or not
 * applying automatically is on.
 */
export async function startAutoApply(jobId: string, { manual = false }: { manual?: boolean } = {}) {
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: { id: true, userId: true, stage: true, url: true, application: { select: { status: true } }, user: { select: { preferences: { select: { autoApply: true } } } } },
  });
  if (!job || (!manual && !job.user.preferences?.autoApply)) return;
  if (!(BEFORE_APPLYING as readonly string[]).includes(job.stage)) return;
  // Never twice: sent already, or being sent.
  if (job.application && (job.application.status === "SUBMITTED" || job.application.status === "APPLYING")) return;

  const form = applicationForm(job.url);
  const data = form
    ? { status: "APPLYING" as const, site: form.site, formUrl: form.formUrl, message: null, answers: [], screenshot: null }
    : { status: "NEEDS_YOU" as const, site: null, formUrl: null, message: `Not sent: ${whyNotApplicable(job.url)}`, answers: [], screenshot: null };
  await db.application.upsert({ where: { jobId }, create: { userId: job.userId, jobId, ...data }, update: data });
  if (!form) return;

  queue = queue.then(() => sendApplication(jobId)).catch((error) => console.error(`Applying to job ${jobId} failed`, error));
}

/** Fills in and submits the job's application, and records what happened. */
async function sendApplication(jobId: string) {
  try {
    const input = await formInput(jobId);
    const result = await fillAndSubmit(input);
    const submitted = result.outcome === "SUBMITTED";
    await db.application.update({
      where: { jobId },
      data: {
        status: result.outcome,
        message: result.message,
        answers: result.answers,
        screenshot: result.screenshot ? new Uint8Array(result.screenshot) : null,
        submittedAt: submitted ? new Date() : null,
      },
    });
    if (submitted) {
      const job = await db.job.findUniqueOrThrow({ where: { id: jobId } });
      if ((BEFORE_APPLYING as readonly string[]).includes(job.stage)) {
        await applyMove(job, "APPLIED", (await topPosition(job.userId, "APPLIED")) - POSITION_GAP);
      }
    }
  } catch (error) {
    console.error(`Applying to job ${jobId} failed`, error);
    await db.application.update({
      where: { jobId },
      data: { status: "FAILED", message: `Not sent: ${error instanceof Error ? error.message : "something went wrong"}` },
    });
  }
}

/** Everything the form needs: the applicant, the tailored resume and cover letter as PDFs, and the job. */
export async function formInput(jobId: string): Promise<FormInput> {
  const job = await db.job.findUniqueOrThrow({
    where: { id: jobId },
    include: {
      resume: { omit: { file: false } },
      coverLetters: { where: { status: "COMPLETE" }, orderBy: { createdAt: "desc" }, take: 1 },
      foundJobs: { select: { publisher: true, source: true }, take: 1 },
      user: { include: { preferences: true } },
    },
  });
  const form = applicationForm(job.url);
  if (!form) throw new Error(whyNotApplicable(job.url));
  const prefs = job.user.preferences;
  if (!prefs) throw new Error("Save your job preferences on the Profile page first.");
  const master = await db.resume.findFirst({ where: { userId: job.userId, isMaster: true }, omit: { file: false } });
  const resume = job.resume ?? master;
  if (!resume?.file) throw new Error("There's no resume file for this job.");
  const resumeFile = resume.file;
  const isDocx = resume.mimeType === DOCX_MIME;

  const applicant = await applicantFrom(prefs, master?.text ?? resume.text, master?.mimeType === DOCX_MIME ? master.file : null);
  const fileBase = applicant.name.replace(/[\\/:*?"<>|]+/g, "-");
  const resumePdf = isDocx ? await docxToPdf(new Uint8Array(resumeFile)) : new Uint8Array(resumeFile);
  const letter = job.coverLetters[0] ?? null;
  const coverLetterFile = letter
    ? {
        name: `${fileBase} - Cover Letter.pdf`,
        mimeType: "application/pdf",
        buffer: Buffer.from(await docxToPdf(new Uint8Array(await letterDocx(letter.body, isDocx ? Buffer.from(resumeFile) : null, headlineTitle(job.title))))),
      }
    : null;

  const start = new Date(Date.now() + NOTICE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const found = job.foundJobs[0];
  return {
    form,
    applicant,
    desiredSalary: desiredSalary(`${job.salary ?? ""}\n${job.description}`, prefs.minSalary),
    earliestStart: start,
    foundOn: found?.publisher ?? (found?.source === "JSEARCH" ? "Job board" : "Company website"),
    resumeText: resume.text,
    coverLetter: letter?.body ?? null,
    job: { title: job.title, company: job.company, description: job.description },
    resume: isDocx || !resume.mimeType
      ? { name: `${fileBase} - Resume.pdf`, mimeType: "application/pdf", buffer: Buffer.from(resumePdf) }
      : { name: resume.fileName, mimeType: resume.mimeType, buffer: Buffer.from(resumePdf) },
    coverLetterFile,
  };
}
