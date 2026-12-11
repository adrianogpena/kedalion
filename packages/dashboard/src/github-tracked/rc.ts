export type RcStepState = "ok" | "fail" | "none";

export interface RcBuild {
  date: string;
  version: string | null;
  failed: boolean;
  /** Keyed by the column header of the build table. */
  steps: Record<string, RcStepState>;
  /** First link found in a cell after the version. */
  link?: string;
}
export interface RcModule {
  name: string;
  /** Step column headers in table order. */
  steps: string[];
  builds: RcBuild[];
}
export interface RcInfo {
  modules: RcModule[];
  warnings: string[];
}

const stepState = (cell: string): RcStepState => (cell.includes("✅") ? "ok" : cell.includes("❌") ? "fail" : "none");

function cells(line: string): string[] {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return t.split("|").map((c) => c.trim());
}

const isSeparator = (c: readonly string[]): boolean => c.length > 0 && c.every((x) => /^:?-+:?$/.test(x));

function parseRow(c: readonly string[], headers: readonly string[]): RcBuild | null {
  if (c.length < 3) return null;
  const date = c[0] ?? "";
  if (!date) return null;
  const raw = (c[1] ?? "").replace(/`/g, "").trim();
  const failed = /failed/i.test(raw) || !raw;
  const steps: Record<string, RcStepState> = {};
  let link: string | undefined;
  for (let i = 2; i < c.length; i++) {
    const cell = c[i] ?? "";
    steps[headers[i] || `step${i - 1}`] = stepState(cell);
    link ??= /\]\((https?:[^)\s]+)\)/.exec(cell)?.[1];
  }
  return { date, version: failed ? null : raw, failed, steps, ...(link ? { link } : {}) };
}

/** A build report has the marker and a markdown table; empty marker = never. */
export function isRcComment(body: string, marker: string): boolean {
  return !!marker && body.includes(marker) && /^\s*\|.*\|\s*$/m.test(body);
}

export function parseRcComment(body: string): RcInfo {
  const modules: RcModule[] = [];
  const warnings: string[] = [];
  let current: RcModule | null = null;
  let headers: string[] | null = null;
  let warn: string[] | null = null;
  for (const line of body.split(/\r?\n/)) {
    const l = line.trim();
    if (/^>\s*\[!WARNING\]/i.test(l)) {
      warn = [];
      continue;
    }
    if (warn) {
      if (l.startsWith(">")) {
        const text = l.replace(/^>\s?/, "").trim();
        if (text) warn.push(text);
        continue;
      }
      warnings.push(...warn);
      warn = null;
    }
    const h = /^#{1,6}\s+(.+)$/.exec(l);
    if (h?.[1]) {
      current = { name: h[1].trim(), steps: [], builds: [] };
      modules.push(current);
      headers = null;
      continue;
    }
    if (l.startsWith("|")) {
      if (!current) {
        current = { name: "", steps: [], builds: [] };
        modules.push(current);
      }
      const c = cells(l);
      if (isSeparator(c)) continue;
      if (!headers) {
        headers = c;
        current.steps = c.slice(2).filter(Boolean);
        continue;
      }
      const build = parseRow(c, headers);
      if (build) current.builds.push(build);
    }
  }
  if (warn) warnings.push(...warn);
  return { modules, warnings };
}
