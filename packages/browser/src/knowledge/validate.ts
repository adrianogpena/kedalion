import { createRedactor } from "@kedalion/core";
import { type BrowserStores, EXTRACTORS_PER_ORIGIN, EXTRACTORS_TOTAL, NOTES_PER_ORIGIN, NOTES_TOTAL, NOTE_TEXT_MAX } from "../ext/g1";
import { browserError } from "../ext/g1";

export const NAME_MAX = 40;
export const FIELDS_MAX = 30;
export const ATTRS = ["text", "value", "href", "src", "alt", "title"] as const;

export interface ExtractorField {
  name: string;
  target?: string;
  selector?: string;
  label?: string;
  text?: string;
  scope?: string;
  attr?: (typeof ATTRS)[number];
  all?: boolean;
}

const redactor = createRedactor();

export function checkName(name: string | undefined, what: string): string {
  const n = (name ?? "").trim();
  if (!n || n.length > NAME_MAX) throw browserError("invalid_args", `${what} needs a name of 1..${NAME_MAX} characters`);
  return n;
}

/** Validates a note like `browser_notes set`; returns the one-paragraph text. Throws `invalid_args`. */
export function checkNote(stores: BrowserStores, origin: string, name: string, rawText: string | undefined): string {
  const text = (rawText ?? "").replace(/\s+/g, " ").trim();
  if (!text) throw browserError("invalid_args", `A note needs text of 1..${NOTE_TEXT_MAX} characters`);
  if (text.length > NOTE_TEXT_MAX) throw browserError("invalid_args", `A note is at most ${NOTE_TEXT_MAX} characters`);
  if (redactor.redact(text) !== text) {
    throw browserError("invalid_args", "The note looks like it contains a secret; notes are stored as plain text");
  }
  if (!stores.notes.get(origin, name)) {
    if (stores.notes.countFor(origin) >= NOTES_PER_ORIGIN) {
      throw browserError("invalid_args", `${NOTES_PER_ORIGIN} notes are already saved for ${origin}; remove one`);
    }
    if (stores.notes.count() >= NOTES_TOTAL) {
      throw browserError("invalid_args", `${NOTES_TOTAL} notes are already saved; remove one`);
    }
  }
  return text;
}

/** Validates the fields of an extractor like `browser_extractor set`; returns the normalised fields. Throws `invalid_args` / `not_found`. */
export function checkExtractor(stores: BrowserStores, origin: string, name: string, raw: unknown): ExtractorField[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw browserError("invalid_args", "fields must be a JSON array");
    }
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > FIELDS_MAX) {
    throw browserError("invalid_args", `fields must be a JSON array of 1..${FIELDS_MAX} entries`);
  }
  const seen = new Set<string>();
  const out: ExtractorField[] = [];
  value.forEach((f, i) => {
    const bad = (reason: string) => browserError("invalid_args", `fields[${i}]: ${reason}`);
    if (!f || typeof f !== "object" || Array.isArray(f)) throw bad("must be an object");
    const o = f as Record<string, unknown>;
    const allowed = ["name", "target", "selector", "label", "text", "scope", "attr", "all"];
    for (const k of Object.keys(o)) if (!allowed.includes(k)) throw bad(`unknown key ${k}`);
    if (typeof o.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.name)) {
      throw bad("name must be letters, digits and _, not starting with a digit");
    }
    if (seen.has(o.name)) throw bad(`name ${o.name} is used twice`);
    seen.add(o.name);
    const locators = ["target", "selector", "label", "text"].filter((k) => o[k] !== undefined);
    if (locators.length !== 1) throw bad("pass exactly one of target, selector, label, text");
    const loc = locators[0]!;
    if (typeof o[loc] !== "string" || !(o[loc] as string).trim()) throw bad(`${loc} must be a non-empty string`);
    if (o.scope !== undefined && (typeof o.scope !== "string" || !o.scope.trim())) throw bad("scope must be a non-empty string");
    if (o.attr !== undefined && !(ATTRS as readonly unknown[]).includes(o.attr)) throw bad(`attr must be one of ${ATTRS.join(", ")}`);
    if (o.all !== undefined && typeof o.all !== "boolean") throw bad("all must be true or false");
    if (loc === "target" && !stores.targets.get(origin, o.target as string)) {
      throw browserError("not_found", `No saved target "${o.target as string}" for ${origin}`);
    }
    out.push(o as unknown as ExtractorField);
  });
  if (!stores.extractors.get(origin, name)) {
    if (stores.extractors.countFor(origin) >= EXTRACTORS_PER_ORIGIN) {
      throw browserError("invalid_args", `${EXTRACTORS_PER_ORIGIN} extractors are already saved for ${origin}; remove one`);
    }
    if (stores.extractors.count() >= EXTRACTORS_TOTAL) {
      throw browserError("invalid_args", `${EXTRACTORS_TOTAL} extractors are already saved; remove one`);
    }
  }
  return out;
}

/** Fields of a stored extractor (`text` is the JSON); [] when unreadable. */
export function parseStoredFields(json: string): ExtractorField[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as ExtractorField[]) : [];
  } catch {
    return [];
  }
}
