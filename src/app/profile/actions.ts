"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

/** The "Applying for you" section: the switch and the answers application forms ask for. */
export async function saveApplicantAnswers(formData: FormData) {
  const user = await requireUser();
  const yesNo = (name: string) => {
    const v = formData.get(name);
    return v === "yes" ? true : v === "no" ? false : null;
  };
  const text = (name: string) => String(formData.get(name) ?? "").trim() || null;
  const data = {
    autoApply: formData.get("autoApply") === "on",
    applicantName: text("applicantName"),
    workAuthorized: yesNo("workAuthorized"),
    needsSponsorship: yesNo("needsSponsorship"),
    usPerson: yesNo("usPerson"),
    willingToRelocate: yesNo("willingToRelocate"),
    noticePeriod: text("noticePeriod"),
  };
  await db.jobPreferences.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
  revalidatePath("/profile");
}
