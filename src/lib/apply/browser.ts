import { chromium, type Browser, type Page } from "playwright-core";
import { answerQuestions, type AnswerInput } from "./answer";
import { attachFile, fillField, type Upload } from "./fill";
import { emptyRequired, readFields, type Field } from "./form";
import type { ApplicationForm } from "./sites";

export interface FormResult {
  outcome: "SUBMITTED" | "NEEDS_YOU";
  message: string;
  answers: { question: string; answer: string }[];
  screenshot: Buffer | null;
}

export interface FormInput extends Omit<AnswerInput, "fields"> {
  form: ApplicationForm;
  resume: Upload;
  coverLetterFile: Upload | null;
  /** Fill everything in but don't press submit (for checking a form). */
  dryRun?: boolean;
}

const CONFIRMED = /thank(s| you)[^.]{0,40}(apply|application|interest|submitting)|application (was |has been )?(successfully )?(submitted|received|sent)|we('ve| have) received your application|successfully (submitted|applied)|your application is on its way/i;

/** Opens the form in a headless browser, answers it, and submits it unless something needs the applicant. */
export async function fillAndSubmit(input: FormInput): Promise<FormResult> {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(15_000);
    return await run(page, input);
  } finally {
    await browser.close().catch(() => {});
  }
}

async function run(page: Page, input: FormInput): Promise<FormResult> {
  const answers: FormResult["answers"] = [];
  const stop = async (message: string): Promise<FormResult> => ({ outcome: "NEEDS_YOU", message, answers, screenshot: await shot(page) });

  await page.goto(input.form.formUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  // Some forms (Ashby's) are drawn after the page loads.
  await page.waitForSelector('input[type="email"], input[type="text"], textarea', { state: "visible", timeout: 20_000 }).catch(() => {});
  await dismissCookies(page);

  let fields = await readFields(page);
  if (!fields.some((f) => f.kind !== "file")) return stop("There's no application form on the page; the job may be closed.");

  // Files: the tailored resume, and the cover letter where one is asked for. "Autofill from
  // resume" boxes (Ashby's) are skipped: they rewrite the form.
  const text = (f: Field) => `${f.label} ${f.hint}`;
  const files = fields.filter((f) => f.kind === "file" && !/autofill|auto-fill|import/i.test(text(f)));
  const resumeField =
    files.find((f) => /resume|cv\b|curriculum/i.test(text(f)) && !/cover/i.test(text(f))) ?? files.find((f) => f.required && !/cover/i.test(text(f)));
  const coverField = files.find((f) => f !== resumeField && /cover/i.test(text(f)));
  const missing: string[] = [];
  if (resumeField) {
    await attachFile(page, resumeField, input.resume);
    answers.push({ question: resumeField.label || "Resume", answer: input.resume.name });
  }
  if (coverField) {
    if (input.coverLetterFile) {
      await attachFile(page, coverField, input.coverLetterFile);
      answers.push({ question: coverField.label || "Cover letter", answer: input.coverLetterFile.name });
    } else if (coverField.required) {
      missing.push("a cover letter (write one on the job page)");
    }
  }
  for (const f of files) if (f.required && f !== resumeField && f !== coverField) missing.push(f.label || "a file upload");

  // Typed and chosen answers. Attaching files can redraw the form, so it's read again first.
  if (resumeField || coverField) fields = await readFields(page);
  const questions = fields.filter((f) => f.kind !== "file");
  const values = await answerQuestions({ ...input, fields: questions });
  for (const field of questions) {
    const value = values.get(field.key) ?? null;
    if (value === null) {
      if (field.required) missing.push(field.label || "an unlabeled question");
      continue;
    }
    if (await fillField(page, field, value)) answers.push({ question: field.label, answer: value });
    else if (field.required) missing.push(`${field.label} (couldn't enter "${value}")`);
  }
  for (const field of await emptyRequired(page, fields.filter((f) => f.kind !== "file"))) {
    if (!missing.some((m) => m.startsWith(field.label))) missing.push(field.label || "an unlabeled question");
  }
  if (missing.length) return stop(`Not sent: it needs your answer to ${list(missing)}.`);
  if (input.dryRun) return stop("Dry run: everything is filled in; submit wasn't pressed.");

  return submit(page, answers, stop);
}

async function submit(page: Page, answers: FormResult["answers"], stop: (m: string) => Promise<FormResult>): Promise<FormResult> {
  const button = page.locator('button, input[type="submit"]').filter({ hasText: /submit|send application/i }).last();
  const fallback = page.locator('input[type="submit"]').last();
  const target = (await button.count()) ? button : fallback;
  if (!(await target.count())) return stop("Not sent: couldn't find the form's submit button.");
  const startUrl = page.url();
  await target.scrollIntoViewIfNeeded();
  await target.click();

  for (let second = 0; second < 45; second++) {
    await page.waitForTimeout(1_000);
    const text = await page.locator("body").innerText().catch(() => "");
    const moved = page.url() !== startUrl && /confirm|thank|success|submitted|applied/i.test(page.url());
    if (moved || CONFIRMED.test(text)) {
      return { outcome: "SUBMITTED", message: "Application sent.", answers, screenshot: await shot(page) };
    }
    if (await captchaChallenge(page)) {
      return stop("Not sent: the site asked for a CAPTCHA puzzle. Open the job's link to apply; your answers are below.");
    }
    if (second >= 6) {
      const errors = await formErrors(page);
      if (errors.length) return stop(`Not sent: the form said ${list(errors.map((e) => `"${e}"`))}.`);
    }
  }
  return stop("Pressed submit, but couldn't tell whether it went through. Check your email for a confirmation before applying again.");
}

/** A CAPTCHA puzzle on screen (an invisible check that passed doesn't count). */
async function captchaChallenge(page: Page) {
  const frames = page.locator('iframe[src*="hcaptcha.com"][src*="challenge"], iframe[src*="recaptcha"][src*="bframe"], iframe[src*="challenges.cloudflare.com"]');
  for (let i = 0; i < (await frames.count()); i++) {
    const box = await frames.nth(i).boundingBox().catch(() => null);
    if (box && box.height > 100 && (await frames.nth(i).isVisible())) return true;
  }
  return false;
}

async function formErrors(page: Page): Promise<string[]> {
  const texts = await page
    .locator('[role="alert"]:visible, .error:visible, [class*="error"]:visible, [class*="Error"]:visible, [aria-invalid="true"]:visible')
    .allInnerTexts()
    .catch(() => [] as string[]);
  return [...new Set(texts.map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => t.length > 2 && t.length < 200))].slice(0, 5);
}

/** Closes a cookie banner that would cover the form: declining where offered. */
async function dismissCookies(page: Page) {
  for (const name of [/^(decline|reject)( all)?$/i, /^accept( all)?$/i]) {
    const button = page.getByRole("button", { name }).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click().catch(() => {});
      return;
    }
  }
}

async function shot(page: Page) {
  return page.screenshot({ type: "jpeg", quality: 55, fullPage: true }).catch(() => null);
}

function list(items: string[]) {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join("; ")} and ${items.at(-1)}`;
}

async function launch(): Promise<Browser> {
  return chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    // In Docker the app runs as root, and /dev/shm is small.
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
}

export type { Field };
