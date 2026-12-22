import type { Page } from "playwright-core";

export type FieldKind = "text" | "textarea" | "select" | "combobox" | "radio" | "checkbox" | "checkboxes" | "buttons" | "file";

/** One question on an application form. Its elements carry data-sg-key="{key}" in the page. */
export interface Field {
  key: string;
  kind: FieldKind;
  label: string;
  required: boolean;
  /** The choices, for choice fields. Empty for a combobox that suggests as you type. */
  options: string[];
  /** The input's type, name and id, for telling resume and cover letter uploads apart. */
  hint: string;
}

/**
 * Runs in the page: finds the form's visible questions, marks their elements with data-sg-key
 * (and choices with data-sg-opt), and returns them. Plain JavaScript in a string, so the bundler
 * can't add helpers that don't exist in the page.
 */
const READ_FIELDS = String.raw`(() => {
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  const strip = (t) => clean(t).replace(/\s*[*✱]\s*/g, " ").replace(/\(required\)/i, "").trim();
  const shown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const labelOf = (el) => {
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l && clean(l.innerText)) return l;
    }
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const els = by.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean);
      if (els.length) return { innerText: els.map((e) => e.innerText).join(" "), className: "" };
    }
    const wrap = el.closest("label");
    if (wrap) return wrap;
    return null;
  };
  // The text around a group of elements, less the choices' own text: the question.
  const questionAround = (els, optionTexts) => {
    let p = els[0].parentElement;
    for (let depth = 0; p && p !== document.body && depth < 8; depth++, p = p.parentElement) {
      if (!els.every((e) => p.contains(e))) continue;
      let text = clean(p.innerText);
      for (const o of optionTexts) if (o) text = text.split(o).join(" ");
      text = strip(text);
      if (text.length >= 2) return text.slice(0, 400);
    }
    return "";
  };
  const isRequired = (els, labelEl) => {
    if (els.some((e) => e.required || e.getAttribute("aria-required") === "true")) return true;
    if (labelEl && (/[*✱]/.test(labelEl.innerText || "") || /required/i.test(String(labelEl.className || "")))) return true;
    return false;
  };

  // Marks from an earlier read are cleared: the form may have been redrawn since.
  for (const el of document.querySelectorAll("[data-sg-key], [data-sg-opt]")) {
    el.removeAttribute("data-sg-key");
    el.removeAttribute("data-sg-opt");
  }
  const fields = [];
  let n = 0;
  const add = (kind, els, label, required, options, hint) => {
    const key = "f" + n++;
    for (const e of els) e.setAttribute("data-sg-key", key);
    fields.push({ key, kind, label: strip(label).slice(0, 400), required, options, hint });
    return key;
  };
  const done = new Set();

  // Yes/No button groups (Ashby).
  for (const group of document.querySelectorAll('[role="group"]')) {
    const buttons = [...group.querySelectorAll("button[aria-pressed]")];
    if (buttons.length < 2 || !shown(group)) continue;
    const entry = group.parentElement;
    const hidden = entry ? [...entry.querySelectorAll("input")] : [];
    hidden.forEach((h) => done.add(h));
    const labelEl = (hidden[0] && labelOf(hidden[0])) || (entry && entry.querySelector("label"));
    const options = buttons.map((b) => clean(b.innerText));
    buttons.forEach((b) => b.setAttribute("data-sg-opt", clean(b.innerText)));
    add("buttons", buttons, labelEl ? labelEl.innerText : questionAround(buttons, options), isRequired(hidden, labelEl), options, "");
  }

  const els = [...document.querySelectorAll("input, select, textarea")].filter((el) => {
    if (done.has(el) || el.closest("[data-sg-key]")) return false;
    const type = (el.type || "").toLowerCase();
    if (["hidden", "submit", "button", "image", "reset", "search"].includes(type)) return false;
    if (/recaptcha|captcha/i.test(el.name || el.id || "")) return false;
    if (type === "file") return true;
    if (type === "radio" || type === "checkbox") return shown(el) || shown(labelOf(el));
    // Stand-ins behind custom dropdowns (react-select's "requiredInput") aren't questions.
    if (el.getAttribute("aria-hidden") === "true" || getComputedStyle(el).opacity === "0") return false;
    return shown(el);
  });

  // Radios, and checkboxes sharing a name, are one question each.
  const groups = new Map();
  for (const el of els) {
    const type = (el.type || "").toLowerCase();
    if (type !== "radio" && type !== "checkbox") continue;
    const k = type + ":" + (el.name || el.closest("fieldset, [role=radiogroup], [role=group]")?.id || Math.random());
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(el);
  }
  const grouped = new Set();
  for (const [k, members] of groups) {
    const radio = k.startsWith("radio:");
    if (!radio && members.length === 1) continue;
    members.forEach((m) => grouped.add(m));
    const options = members.map((m) => strip((labelOf(m) || {}).innerText || m.value));
    members.forEach((m, i) => m.setAttribute("data-sg-opt", options[i]));
    const fieldset = members[0].closest("fieldset");
    const legend = fieldset && fieldset.querySelector("legend");
    const label = legend && clean(legend.innerText) ? legend.innerText : questionAround(members, options);
    add(radio ? "radio" : "checkboxes", members, label, isRequired(members, legend), options, "");
  }

  for (const el of els) {
    if (grouped.has(el)) continue;
    const type = (el.type || "").toLowerCase();
    const tag = el.tagName.toLowerCase();
    const labelEl = labelOf(el);
    let label = labelEl ? labelEl.innerText : el.getAttribute("aria-label") || "";
    if (!clean(label) || (type === "file" && /^(attach|upload|browse|choose)?\W*$|^(attach|upload|browse|choose)\b/i.test(clean(label)))) label = questionAround([el], []) || el.placeholder || "";
    const required = isRequired([el], labelEl);
    const hint = [type, el.name, el.id].filter(Boolean).join(" ");
    if (tag === "select") {
      const options = [...el.options].filter((o) => o.value !== "").map((o) => clean(o.text));
      add("select", [el], label, required, options, hint);
    } else if (tag === "textarea") {
      add("textarea", [el], label, required, [], hint);
    } else if (type === "file") {
      add("file", [el], label, required, [], hint);
    } else if (type === "checkbox") {
      add("checkbox", [el], label, required, [], hint);
    } else if (el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list" || el.getAttribute("aria-haspopup") === "listbox") {
      add("combobox", [el], label, required, [], hint);
    } else {
      add("text", [el], label, required, [], hint);
    }
  }
  return fields;
})()`;

/** Reads the form's questions; comboboxes are opened to list their choices. */
export async function readFields(page: Page): Promise<Field[]> {
  const fields = (await page.evaluate(READ_FIELDS)) as Field[];
  for (const field of fields) {
    if (field.kind !== "combobox") continue;
    field.options = await comboboxOptions(page, field.key).catch(() => []);
  }
  return fields;
}

async function comboboxOptions(page: Page, key: string) {
  const input = page.locator(`[data-sg-key="${key}"]`).first();
  await input.click({ timeout: 5_000 });
  await page.waitForTimeout(400);
  const options = (await page.locator('[role="option"]:visible').allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
  await page.keyboard.press("Escape");
  // A long list is a type-to-search one (countries, schools): typing finds the choice.
  return options.length > 60 ? [] : [...new Set(options)];
}

/** Runs in the page: whether a question has an answer. ARGS is replaced with [key, kind]. */
const IS_FILLED = String.raw`(([key, kind]) => {
  const els = [...document.querySelectorAll('[data-sg-key="' + key + '"]')];
  if (kind === "buttons") return els.some((e) => e.getAttribute("aria-pressed") === "true");
  if (kind === "radio" || kind === "checkboxes" || kind === "checkbox") return els.some((e) => e.checked);
  if (kind === "file") return els.some((e) => e.files && e.files.length > 0);
  return els.some((e) => e.value.trim() !== "");
})(ARGS)`;

/** The required questions that are still empty. */
export async function emptyRequired(page: Page, fields: Field[]): Promise<Field[]> {
  const empty: Field[] = [];
  for (const field of fields) {
    if (!field.required || field.kind === "combobox") continue;
    const filled = (await page.evaluate(IS_FILLED.replace("ARGS", JSON.stringify([field.key, field.kind])))) as boolean;
    if (!filled) empty.push(field);
  }
  return empty;
}
