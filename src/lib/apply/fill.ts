import type { Page } from "playwright-core";
import type { Field } from "./form";

export interface Upload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Puts one answer into the form. Returns false when it couldn't. */
export async function fillField(page: Page, field: Field, value: string): Promise<boolean> {
  const els = page.locator(`[data-sg-key="${field.key}"]`);
  const el = els.first();
  try {
    switch (field.kind) {
      case "text":
        if (LOCATION.test(field.label)) return await typeLocation(page, field, value);
        await el.fill(value, { timeout: 5_000 });
        return true;
      case "textarea":
        await el.fill(value, { timeout: 5_000 });
        return true;
      case "select": {
        const option = closest(field.options, value);
        if (!option) return false;
        await el.selectOption({ label: option }, { timeout: 5_000 });
        return true;
      }
      case "combobox":
        return await chooseInCombobox(page, field, value);
      case "radio":
      case "checkboxes":
      case "buttons": {
        const wanted = field.kind === "checkboxes" ? value.split("|").map((v) => v.trim()) : [value];
        let any = false;
        for (const w of wanted) {
          const option = closest(field.options, w);
          if (!option) continue;
          const choice = els.and(page.locator(`[data-sg-opt="${cssString(option)}"]`)).first();
          if (field.kind === "buttons") await choice.click({ timeout: 5_000 });
          else await check(page, choice);
          any = true;
        }
        return any;
      }
      case "checkbox":
        if (/^(yes|true|checked|agree)/i.test(value)) await check(page, el);
        return true;
      case "file":
        return false;
    }
  } catch (error) {
    console.error(`Couldn't fill in "${field.label}"`, error instanceof Error ? error.message.split("\n")[0] : error);
    return false;
  }
}

export async function attachFile(page: Page, field: Field, file: Upload) {
  await page.locator(`[data-sg-key="${field.key}"]`).first().setInputFiles(file, { timeout: 10_000 });
  // Some forms read the file before the next field can be used.
  await page.waitForTimeout(1_500);
}

/** Ticks a radio or checkbox; styled ones hide the input, so its label is clicked instead. */
async function check(page: Page, input: ReturnType<Page["locator"]>) {
  try {
    await input.check({ timeout: 3_000 });
  } catch {
    await input.evaluate("(el) => el.click()");
  }
}

const LOCATION = /location|city|where (do|are) you (live|located|based)/i;
const SUGGESTIONS = '[role="option"]:visible, .dropdown-results > *:visible, .pac-item:visible';

/**
 * Location boxes (Lever's) search as you type and keep only a picked suggestion: types the answer
 * key by key and picks the suggestion that matches ("Sherman Oaks, CA" → "Sherman Oaks, CA, USA").
 * Without suggestions the typed text stays.
 */
async function typeLocation(page: Page, field: Field, value: string) {
  const input = page.locator(`[data-sg-key="${field.key}"]`).first();
  await input.click({ timeout: 5_000 });
  await input.fill("");
  await input.pressSequentially(value, { delay: 60 });
  await page.waitForTimeout(2_500);
  const suggestions = page.locator(SUGGESTIONS);
  const texts = (await suggestions.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const pick = closest(texts, value);
  if (pick) await suggestions.nth(texts.indexOf(pick)).click({ timeout: 5_000 });
  else if (texts.length) await page.keyboard.press("Escape");
  return (await input.inputValue()).trim() !== "";
}

/** Types into a combobox and picks the matching choice, or the first suggestion for type-to-search ones. */
async function chooseInCombobox(page: Page, field: Field, value: string) {
  const input = page.locator(`[data-sg-key="${field.key}"]`).first();
  const target = field.options.length ? closest(field.options, value) : value;
  if (!target) return false;
  await input.click({ timeout: 5_000 });
  await input.fill("");
  await input.pressSequentially(target.slice(0, 40), { delay: 30 });
  await page.waitForTimeout(1_200);
  const options = page.locator('[role="option"]:visible');
  const texts = (await options.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  if (!texts.length) {
    // Nothing to pick: a free-text field with suggestions turned off.
    await page.keyboard.press("Tab");
    return !field.options.length;
  }
  const pick = closest(texts, target) ?? (field.options.length ? null : texts[0]);
  if (!pick) {
    await page.keyboard.press("Escape");
    return false;
  }
  await options.nth(texts.indexOf(pick)).click({ timeout: 5_000 });
  return true;
}

/** The option that is the answer: exact, then ignoring case and punctuation, then one containing the other. */
export function closest(options: string[], value: string): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const v = norm(value);
  if (!v) return null;
  return (
    options.find((o) => o === value) ??
    options.find((o) => norm(o) === v) ??
    options.find((o) => norm(o).startsWith(v) || v.startsWith(norm(o))) ??
    options.find((o) => norm(o).includes(v) || (norm(o).length > 2 && v.includes(norm(o)))) ??
    null
  );
}

function cssString(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
