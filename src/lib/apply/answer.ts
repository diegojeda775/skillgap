import { z } from "zod";
import { callStructured } from "@/lib/analysis/pipeline";
import { getProviders } from "@/lib/analysis/providers";
import type { Applicant } from "./applicant";
import type { Field } from "./form";

const answersSchema = z.object({
  answers: z.array(
    z.object({
      key: z.string(),
      /** The answer; for a choice question, one of its options exactly (several joined with " | " for checkboxes). Null leaves it empty. */
      value: z.string().nullable(),
    }),
  ),
});

const SYSTEM = `You fill in a job application form for the applicant, who has asked you to send it for them.
Every answer must be true. Use only the APPLICANT FACTS, the RESUME and the COVER LETTER; never invent
experience, employers, dates, degrees, certifications, licenses, clearances, references or numbers.

For each question return its key and a value:
- Choice questions (options listed): the value must be one of the options, copied exactly. For checkboxes
  with several options, join the chosen options with " | ".
- A single checkbox: "yes" to tick it, null to leave it.
- Return null when the facts don't answer the question. Never guess to fill a required question: null on
  a required question means the applicant answers it.
- Voluntary self-identification (gender, race, ethnicity, Hispanic/Latino, veteran, disability, sexual
  orientation, transgender, pronouns): choose the option that declines to answer ("Decline to self-identify",
  "I don't wish to answer"…). If there is no such option, null. Disability signature or name: null.
- Export control (ITAR/EAR "U.S. person") questions: from the U.S. PERSON fact. Security clearance held: null.
- Work authorization, visa sponsorship, relocation, notice period, start date and salary: from the facts.
  A start date asked as a date: the EARLIEST START DATE fact. Salary: the DESIRED SALARY fact, as a plain
  number if the field looks numeric.
- Name parts: split the applicant's name (first name = first word; last name = the rest). "Preferred name":
  the first name.
- Current or most recent employer and title: from the resume's most recent job.
- Location or city: the LOCATION fact. Country: "United States" (or the closest option).
- Years of experience with something: only when the resume's dates clearly show it; otherwise null.
- "How did you hear about us": the FOUND ON fact, or the closest option ("Job board", "Company website"…).
- Acknowledgements that the information is accurate, or that the applicant has read the privacy notice
  or terms: "yes" / the agreeing option. Consent to marketing texts, SMS or WhatsApp: the declining option, or null.
- Open questions ("Why do you want to work here?", "Tell us about…"): 2 to 4 sentences in the first
  person, plain and specific, drawn from the resume and the job ad. No claims the resume doesn't support.
- A cover letter text box: the COVER LETTER, if there is one; otherwise null.
- Website or portfolio, LinkedIn, GitHub: the facts; null if missing.
- File uploads are handled separately: return null for them.`;

export interface AnswerInput {
  applicant: Applicant;
  desiredSalary: string | null;
  earliestStart: string;
  foundOn: string | null;
  resumeText: string;
  coverLetter: string | null;
  job: { title: string; company: string | null; description: string };
  fields: Field[];
}

/** Answers for each question key; null when it should stay empty. Throws if no AI is set up or it fails. */
export async function answerQuestions(input: AnswerInput): Promise<Map<string, string | null>> {
  const provider = getProviders()[0];
  if (!provider) throw new Error("No AI provider is set up to answer the application's questions.");
  const a = input.applicant;
  const yesNo = (v: boolean | null) => (v === null ? "unknown" : v ? "yes" : "no");
  const facts = [
    `NAME: ${a.name}`,
    `EMAIL: ${a.email ?? "unknown"}`,
    `PHONE: ${a.phone ?? "unknown"}`,
    `LOCATION: ${a.location ?? "unknown"}`,
    `LINKEDIN: ${a.linkedin ?? "none"}`,
    `GITHUB: ${a.github ?? "none"}`,
    `WEBSITE: ${a.website ?? "none"}`,
    `AUTHORIZED TO WORK IN THE US: ${yesNo(a.workAuthorized)}`,
    `NEEDS VISA SPONSORSHIP NOW OR IN THE FUTURE: ${yesNo(a.needsSponsorship)}`,
    `U.S. PERSON UNDER ITAR/EAR (CITIZEN, PERMANENT RESIDENT, REFUGEE OR ASYLEE): ${yesNo(a.usPerson)}`,
    `WILLING TO RELOCATE: ${yesNo(a.willingToRelocate)}`,
    `NOTICE PERIOD: ${a.noticePeriod ?? "unknown"}`,
    `EARLIEST START DATE: ${input.earliestStart}`,
    `DESIRED SALARY: ${input.desiredSalary ?? "unknown"}`,
    `FOUND ON: ${input.foundOn ?? "unknown"}`,
    `TODAY: ${new Date().toISOString().slice(0, 10)}`,
  ].join("\n");
  const questions = input.fields
    .filter((f) => f.kind !== "file")
    .map((f) => ({ key: f.key, question: f.label, type: f.kind, required: f.required, ...(f.options.length && { options: f.options }) }));

  const prompt = [
    `APPLICANT FACTS\n${facts}`,
    `JOB: ${input.job.title}${input.job.company ? ` at ${input.job.company}` : ""}\n${input.job.description.slice(0, 6000)}`,
    `RESUME\n${input.resumeText.slice(0, 12000)}`,
    `COVER LETTER\n${input.coverLetter ?? "(none)"}`,
    `QUESTIONS\n${JSON.stringify(questions, null, 1)}`,
  ].join("\n\n");

  const output = await callStructured(null, provider, "APPLY", answersSchema, SYSTEM, prompt);
  if (!output) throw new Error(`${provider.label} couldn't answer the application's questions.`);
  return new Map(output.answers.map((x) => [x.key, x.value?.trim() ? x.value.trim() : null]));
}
