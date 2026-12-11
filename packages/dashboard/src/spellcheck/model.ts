export const MAX_TEXT = 6000;
export const AUTO = "auto";
export const MAX_LANGUAGES = 30;
const CODE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** Variants LanguageTool accepts in `preferredVariants`. */
const VARIANTS = new Set(["en-GB", "en-US", "de-AT", "de-CH", "de-DE", "pt-BR", "pt-PT", "ca-ES", "ca-ES-valencia"]);

export type IssueKind = "spelling" | "grammar" | "semantic" | "style";

export interface Issue {
  kind: IssueKind;
  offset: number;
  /** The exact wrong span. */
  text: string;
  /** The first replacement, "" when there is none. */
  fix: string;
  alternatives: string[];
  reason: string;
}

export interface SpellResult {
  language: string;
  issues: Issue[];
}

export interface Language {
  code: string;
  label: string;
}

export const BUILTIN_LANGUAGES: readonly Language[] = [{ code: "en-US", label: "English" }];

export const isLanguageCode = (code: string): boolean => code === AUTO || CODE_RE.test(code);

/** The built-in English plus the `code | label` lines of `text` (invalid and duplicate lines skipped). */
export function parseLanguages(text: string): Language[] {
  const out = [...BUILTIN_LANGUAGES];
  for (const line of text.split(/\r?\n/)) {
    const [rawCode = "", ...rest] = line.split("|");
    const code = rawCode.trim();
    if (!CODE_RE.test(code) || out.some((l) => l.code === code)) continue;
    out.push({ code, label: rest.join("|").trim() || code });
    if (out.length >= MAX_LANGUAGES) break;
  }
  return out;
}

/** `preferredVariants` for `auto`: `en-US` plus the configured codes that are variants. */
export function preferredVariants(languages: string): string {
  const out = ["en-US"];
  for (const l of parseLanguages(languages)) if (VARIANTS.has(l.code) && !out.includes(l.code)) out.push(l.code);
  return out.join(",");
}

export function kindOf(categoryId: string, ruleId: string): IssueKind {
  if (categoryId === "TYPOS" || /SPELL|MORFOLOGIK/.test(ruleId)) return "spelling";
  if (["SEMANTICS", "CONFUSED_WORDS", "FALSE_FRIENDS", "REDUNDANCY"].includes(categoryId)) return "semantic";
  if (["STYLE", "PLAIN_ENGLISH", "WIKIPEDIA", "TYPOGRAPHY", "CASING"].includes(categoryId)) return "style";
  return "grammar";
}

interface LtMatch {
  message?: unknown;
  offset?: unknown;
  length?: unknown;
  replacements?: unknown;
  rule?: { id?: unknown; category?: { id?: unknown } };
}

/** Reads a `/check` answer; drops matches that do not fit inside `source`; undefined for an odd body. */
export function parseCheck(body: unknown, source: string): SpellResult | undefined {
  if (!body || typeof body !== "object") return undefined;
  const o = body as { matches?: unknown; language?: { detectedLanguage?: { code?: unknown }; code?: unknown } };
  if (!Array.isArray(o.matches)) return undefined;
  const language = String(o.language?.detectedLanguage?.code ?? o.language?.code ?? "");
  const issues: Issue[] = [];
  for (const m of o.matches as LtMatch[]) {
    const offset = Number(m?.offset);
    const length = Number(m?.length);
    if (!Number.isInteger(offset) || !Number.isInteger(length) || length <= 0 || offset < 0 || offset + length > source.length) continue;
    const replacements = (Array.isArray(m.replacements) ? m.replacements : [])
      .map((r) => (r && typeof r === "object" ? (r as { value?: unknown }).value : undefined))
      .filter((v): v is string => typeof v === "string" && v !== "")
      .slice(0, 5);
    issues.push({
      kind: kindOf(String(m.rule?.category?.id ?? ""), String(m.rule?.id ?? "")),
      offset,
      text: source.slice(offset, offset + length),
      fix: replacements[0] ?? "",
      alternatives: replacements.slice(1),
      reason: typeof m.message === "string" ? m.message.slice(0, 300) : "",
    });
  }
  return { language, issues };
}

/** The `/check` URL of a server setting; undefined when it is not http(s). */
export function checkUrl(server: string): string | undefined {
  try {
    const u = new URL(server.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return `${u.href.replace(/\/+$/, "")}/check`;
  } catch {
    return undefined;
  }
}

/** Replaces the span of `issue` with `fix`; drops issues overlapping it and shifts the later offsets. */
export function applyFix(text: string, issues: Issue[], issue: Issue, fix = issue.fix): { text: string; issues: Issue[] } {
  if (!fix) return { text, issues };
  const delta = fix.length - issue.text.length;
  const end = issue.offset + issue.text.length;
  const overlaps = (i: Issue) => i.offset < end && i.offset + i.text.length > issue.offset;
  return {
    text: text.slice(0, issue.offset) + fix + text.slice(end),
    issues: issues.filter((i) => i !== issue && !overlaps(i)).map((i) => (i.offset > issue.offset ? { ...i, offset: i.offset + delta } : i)),
  };
}

/** Every first fix applied right to left, skipping overlaps. */
export function applyAll(text: string, issues: Issue[]): string {
  let out = text;
  let floor = Infinity;
  for (const i of [...issues].sort((a, b) => b.offset - a.offset)) {
    if (!i.fix || i.offset + i.text.length > floor) continue;
    out = out.slice(0, i.offset) + i.fix + out.slice(i.offset + i.text.length);
    floor = i.offset;
  }
  return out;
}
