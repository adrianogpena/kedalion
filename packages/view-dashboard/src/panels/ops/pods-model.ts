import { loadUiState, saveUiState } from "../../../../ui/src/core/ui-state";

export interface PodItem {
  cluster: string;
  context: string;
  namespace: string;
  name: string;
  status: string;
  tone: "ok" | "warn" | "err" | "muted" | "info";
  healthy: boolean;
  ready: string;
  restarts: number;
  lastRestartAt?: string;
  startedAt?: string;
  urls: string[];
}

export interface PodsClusterState {
  context: string;
  namespace: string;
  error?: { class: string; message: string; login: boolean };
}

export interface PodsPanelData {
  clusters: PodsClusterState[];
  pods: PodItem[];
}

export interface PodEntry {
  context: string;
  namespace: string;
  pattern: string;
}

/** One entry per line `<context> <namespace> <pod-substring>`; `p1,p2` splits; blank, `#` and malformed lines skipped. */
export function parseEntries(text: string): PodEntry[] {
  const out: PodEntry[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.split(/\s+/);
    if (m.length < 3) continue;
    for (const p of m.slice(2).join(" ").split(",")) {
      const pattern = p.trim();
      if (pattern) out.push({ context: m[0]!, namespace: m[1]!, pattern });
    }
  }
  return out;
}

export interface PodSection {
  key: string;
  context: string;
  namespace: string;
  rows: { entry: PodEntry; pods: PodItem[] }[];
}

/** Entry order; a pod shows once, under the first matching entry; entries of one cluster share a section. */
export function buildSections(entries: readonly PodEntry[], pods: readonly PodItem[]): PodSection[] {
  const seen = new Set<string>();
  const sections: PodSection[] = [];
  for (const entry of entries) {
    const key = `${entry.context}/${entry.namespace}`;
    let s = sections.find((x) => x.key === key);
    if (!s) {
      s = { key, context: entry.context, namespace: entry.namespace, rows: [] };
      sections.push(s);
    }
    const needle = entry.pattern.toLowerCase();
    const matches = pods.filter((p) => p.context === entry.context && p.namespace === entry.namespace && p.name.toLowerCase().includes(needle) && !seen.has(`${key}/${p.name}`));
    for (const p of matches) seen.add(`${key}/${p.name}`);
    s.rows.push({ entry, pods: matches });
  }
  return sections;
}

const UI_KEY = "kedalion.dashboard.ui";
type UiState = Record<string, unknown> & { podsLast?: [string, string] };

export async function loadPodsLast(): Promise<[string, string] | undefined> {
  const s = await loadUiState<UiState>(UI_KEY);
  const last = s?.podsLast;
  return Array.isArray(last) && typeof last[0] === "string" && typeof last[1] === "string" ? [last[0], last[1]] : undefined;
}

export async function savePodsLast(pair: [string, string]): Promise<void> {
  const s = (await loadUiState<UiState>(UI_KEY)) ?? {};
  saveUiState(UI_KEY, { ...s, podsLast: pair });
}

export type LogLevel = "error" | "warn" | "info" | "debug";

const LEVEL_RE = /\b(ERROR|SEVERE|FATAL|CRITICAL|WARN|WARNING|INFO|DEBUG|TRACE)\b/;
const STACK_RE = /^\s+at\s|^\s*Caused by:|^\s*\.\.\. \d+ (more|common frames omitted)/;

/** First of ERROR/SEVERE/FATAL/CRITICAL, WARN/WARNING, INFO, DEBUG/TRACE; stack lines without a level are errors. */
export function levelOf(line: string): LogLevel | undefined {
  const m = LEVEL_RE.exec(line);
  if (m) {
    const w = m[1]!;
    if (w === "ERROR" || w === "SEVERE" || w === "FATAL" || w === "CRITICAL") return "error";
    if (w === "WARN" || w === "WARNING") return "warn";
    if (w === "INFO") return "info";
    return "debug";
  }
  return STACK_RE.test(line) ? "error" : undefined;
}
