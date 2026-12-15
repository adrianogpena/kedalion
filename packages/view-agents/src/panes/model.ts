import type { AgentSessionView, AgentsTree, GitBadge } from "@kedalion/contract/agents";
import type { PaneTarget } from "../ctx";
import { agentsPanesStrings as S } from "@kedalion/strings";

export type SessionVariant = "live" | "follow" | "stopped";

/** Live here, read-only follow of an outside session, or a stopped session. */
export function variantOf(s: AgentSessionView): SessionVariant {
  if (s.external === true || s.hanging === true) return "follow";
  if (s.live) return "live";
  return "stopped";
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** "5 minutes ago", "now" under 10 s. */
export function relTime(at: number, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const diff = at - now;
  if (!Number.isFinite(diff) || Math.abs(diff) < 10_000) return rtf.format(0, "second");
  const [unit, ms] = UNITS.find(([, m]) => Math.abs(diff) >= m) ?? ["second", 1000];
  return rtf.format(Math.round(diff / ms), unit);
}

export const NODE_SEP = "\u0000";

/** The project key of a tree node key (`key` or `key<NUL>account`). */
export const projectKeyOf = (node: string): string => node.split(NODE_SEP)[0] ?? node;

export const baseName = (path: string): string => {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
};

/** `…/parent/leaf` of a cwd. */
export function shortCwd(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join("/")}`;
}

export function statusLabel(s: AgentSessionView): string {
  return S.status[s.status] ?? s.status;
}

/** Badge variant and tone dot of a status. */
export function statusTone(s: AgentSessionView): { variant: "live" | "quiet"; tone: "ok" | "warn" | "crit" | "info" | null } {
  switch (s.status) {
    case "running":
      return { variant: "live", tone: null };
    case "needs-you":
      return { variant: "quiet", tone: "warn" };
    case "error":
    case "exited":
      return { variant: "quiet", tone: "crit" };
    case "done":
      return { variant: "quiet", tone: "ok" };
    case "starting":
      return { variant: "quiet", tone: "info" };
    default:
      return { variant: "quiet", tone: null };
  }
}

/** Git badge text (`branch ↑a ↓b n changed`), or null when there is nothing to show. */
export function gitText(g: GitBadge | null | undefined): string | null {
  if (!g || !g.branch) return null;
  const bits = [g.branch];
  if (g.ahead) bits.push(`↑${g.ahead}`);
  if (g.behind) bits.push(`↓${g.behind}`);
  if (g.dirty) bits.push(S.gitChanged(g.dirty));
  return bits.join(" · ");
}

export function sessionsOfProject(sessions: AgentSessionView[], key: string): AgentSessionView[] {
  const k = projectKeyOf(key);
  return sessions.filter((s) => s.project === k).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Project keys of a folder, from the tree. */
export function folderMembers(tree: AgentsTree | null, id: string): { id: string; name: string; items: string[] } | undefined {
  return tree?.folders.find((f) => f.id === id);
}

/** The pane kind a target renders: used to decide whether the mounted pane can stay. */
export function paneKey(t: PaneTarget | null, variant: SessionVariant | "missing" | null): string {
  if (!t) return "none";
  switch (t.kind) {
    case "session":
      return `session:${t.id}:${variant ?? "missing"}`;
    case "project":
      return `project:${t.key}`;
    case "folder":
      return `folder:${t.id}`;
    case "insight":
      return `insight:${t.tab}:${t.sessionId}`;
    default:
      return t.kind;
  }
}
