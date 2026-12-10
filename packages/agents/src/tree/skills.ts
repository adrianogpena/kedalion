import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type SkillState = "on" | "name-only" | "user-invocable-only" | "off";
const STATES: readonly SkillState[] = ["on", "name-only", "user-invocable-only", "off"];

export interface SkillRow {
  name: string;
  kind: "skill" | "agent";
  description: string;
  /** Skills only; agents have no override state. */
  state: SkillState | null;
  source: "global" | "project";
  details: { file: string; modified: number; fields: Record<string, string> };
}

/** Keys of the block between the first two `---` lines; folded/literal block values join the more-indented lines with spaces. */
export function parseFrontmatter(text: string): Record<string, string> {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return {};
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return {};
  const block = lines.slice(1, end);
  const out: Record<string, string> = {};
  for (let i = 0; i < block.length; i++) {
    const m = /^([A-Za-z0-9_.-]+):(.*)$/.exec(block[i]!);
    if (!m) continue;
    let value = m[2]!.trim();
    if (/^[>|][+-]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < block.length && /^\s+\S/.test(block[i + 1]!)) parts.push(block[++i]!.trim());
      value = parts.join(" ");
    }
    value = value.replace(/^(["'])(.*)\1$/, "$2").trim();
    if (value) out[m[1]!] = value;
  }
  return out;
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const entries = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};
const read = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const byName = (a: { name: string }, b: { name: string }) => {
  const l = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  return l !== 0 ? l : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
};

const DETAIL_KEYS = ["argument-hint", "allowed-tools", "tools", "model"] as const;

function detailsOf(file: string, fm: Record<string, string>): SkillRow["details"] {
  let modified = 0;
  try {
    modified = statSync(file).mtimeMs;
  } catch {}
  const fields: Record<string, string> = {};
  for (const k of DETAIL_KEYS) if (fm[k]) fields[k] = fm[k];
  return { file, modified, fields };
}

function overridesOf(configDir: string): Record<string, unknown> {
  try {
    const o = (JSON.parse(read(join(configDir, "settings.json"))) as { skillOverrides?: unknown }).skillOverrides;
    return o && typeof o === "object" ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function skillsIn(root: string, source: SkillRow["source"], over: Record<string, unknown>): SkillRow[] {
  const out: SkillRow[] = [];
  for (const entry of entries(join(root, "skills"))) {
    const dir = join(root, "skills", entry);
    const file = join(dir, "SKILL.md");
    if (!isDir(dir) || !isFile(file)) continue;
    const fm = parseFrontmatter(read(file));
    const name = fm.name || entry;
    const o = over[name];
    const state = STATES.find((s) => s === o) ?? (fm["disable-model-invocation"]?.toLowerCase() === "true" ? "user-invocable-only" : "on");
    out.push({ name, kind: "skill", description: fm.description ?? "", state, source, details: detailsOf(file, fm) });
  }
  return out;
}

function agentsIn(root: string, source: SkillRow["source"]): SkillRow[] {
  const dirRoot = join(root, "agents");
  const out: SkillRow[] = [];
  for (const entry of entries(dirRoot)) {
    const p = join(dirRoot, entry);
    let file: string | undefined;
    let fallback = entry;
    if (isDir(p)) {
      const found = entries(p).filter((f) => f.endsWith(".agent.md") && isFile(join(p, f)));
      if (found.length !== 1) continue;
      file = join(p, found[0]!);
    } else if (entry.endsWith(".md") && isFile(p)) {
      file = p;
      fallback = entry.replace(/(\.agent)?\.md$/, "");
    } else continue;
    const fm = parseFrontmatter(read(file));
    out.push({ name: fm.name || fallback, kind: "agent", description: fm.description ?? "", state: null, source, details: detailsOf(file, fm) });
  }
  return out;
}

/** The skills and agents page: the account's global ones plus, with `folder`, the project's own (shadowing same-named global ones of the same kind). */
export async function listSkillsPage(configDir: string, folder?: string): Promise<SkillRow[]> {
  const over = overridesOf(configDir);
  const global = [...skillsIn(configDir, "global", over), ...agentsIn(configDir, "global")];
  if (!folder) return global.sort(byName);
  const own = join(folder, ".claude");
  const project = [...skillsIn(own, "project", over), ...agentsIn(own, "project")];
  const shadowed = (r: SkillRow) => project.some((p) => p.kind === r.kind && p.name === r.name);
  return [...global.filter((r) => !shadowed(r)), ...project].sort(byName);
}
