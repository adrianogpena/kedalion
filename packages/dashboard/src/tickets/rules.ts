import type { PanelField } from "../types";
import { notifyField, ticketPatternField } from "../ext/g3";
import type { TrackedPr } from "../ext/g8";
import { AUTO_MOVE_RULES, type AutoMoveRule, type Ticket, type TicketBoard, type TicketLink } from "./types";

/** The rules a ticket's PRs fire; closed unmerged PRs are ignored. */
export function firedRules(prs: readonly TrackedPr[], readyLabel: readonly string[]): AutoMoveRule[] {
  const out: AutoMoveRule[] = [];
  const open = prs.filter((p) => p.state === "open");
  if (open.some((p) => !p.draft)) out.push("openPr");
  const labels = readyLabel.map((l) => l.trim().toLowerCase()).filter(Boolean);
  if (labels.length && open.some((p) => p.labels.some((l) => labels.some((x) => l.toLowerCase().includes(x))))) out.push("readyToMerge");
  if (open.length === 0 && prs.some((p) => p.state === "merged")) out.push("merged");
  return out;
}

/** Moves a ticket to `index` of a column (`Infinity` = last); sets `movedAt` on a column change. Renumbers `order`. */
export function moveTicket(board: TicketBoard, id: string, status: string, index: number, now: number): void {
  const all = [...board.tickets].sort((a, b) => a.order - b.order);
  const t = all.find((x) => x.id === id);
  if (!t) return;
  const rest = all.filter((x) => x.id !== id);
  if (t.status !== status) t.movedAt = now;
  t.status = status;
  const inColumn = rest.filter((x) => x.status === status);
  const at = Math.max(0, Math.min(index, inColumn.length));
  const before = inColumn[at];
  const pos = before ? rest.indexOf(before) : inColumn.length ? rest.indexOf(inColumn[inColumn.length - 1] as Ticket) + 1 : rest.length;
  rest.splice(pos, 0, t);
  rest.forEach((x, i) => {
    x.order = i;
  });
  board.tickets.splice(0, board.tickets.length, ...rest);
}

const same = (a: readonly string[] | undefined, b: readonly string[]): boolean => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/** Applies auto-move and its memory to `board` in place; true when something changed. */
export function applyAutoMove(
  board: TicketBoard,
  links: Record<string, TicketLink>,
  opts: { columns: readonly string[]; targets: Record<AutoMoveRule, string>; readyLabel: readonly string[]; autoMove: boolean; now: number },
): boolean {
  const lower = opts.columns.map((c) => c.toLowerCase());
  const targetIdx = (rule: AutoMoveRule): number => {
    const name = (opts.targets[rule] ?? "").trim().toLowerCase();
    return name ? lower.indexOf(name) : -1;
  };
  let changed = false;
  for (const t of [...board.tickets]) {
    const link = links[t.id];
    if (!link) continue;
    const fired = firedRules(link.prs, opts.readyLabel);
    const seen = board.autoMoveMemory[t.key] ?? [];
    if (t.autoMove ?? opts.autoMove) {
      const current = lower.indexOf(t.status.toLowerCase());
      let best = -1;
      if (current >= 0) {
        for (const rule of fired) {
          if (seen.includes(rule)) continue;
          const idx = targetIdx(rule);
          if (idx > current && idx > best) best = idx;
        }
      }
      if (best >= 0) {
        moveTicket(board, t.id, opts.columns[best] as string, Infinity, opts.now);
        t.autoMovedAt = opts.now;
        changed = true;
      }
    }
    if (fired.length === 0) {
      if (board.autoMoveMemory[t.key]) {
        delete board.autoMoveMemory[t.key];
        changed = true;
      }
    } else if (!same(board.autoMoveMemory[t.key], fired)) {
      board.autoMoveMemory[t.key] = fired;
      changed = true;
    }
  }
  return changed;
}

/** Drift flag of L162; `muted` when the flag is dismissed for the current Jira status. */
export function jiraDrift(
  ticket: Ticket,
  jiraStatus: string | undefined,
  columns: readonly string[],
  statusMap: Record<string, string>,
): { expected: string; direction: "ahead" | "behind"; muted: boolean } | undefined {
  const status = (jiraStatus ?? "").trim();
  if (!status) return undefined;
  const lowered = status.toLowerCase();
  const mapKey = Object.keys(statusMap).find((k) => k.trim().toLowerCase() === lowered);
  const want = mapKey === undefined ? undefined : statusMap[mapKey];
  if (!want) return undefined;
  const lower = columns.map((c) => c.toLowerCase());
  const expectedIdx = lower.indexOf(want.trim().toLowerCase());
  if (expectedIdx < 0) return undefined;
  const found = lower.indexOf(ticket.status.toLowerCase());
  const current = found < 0 ? 0 : found;
  if (current === expectedIdx) return undefined;
  return { expected: columns[expectedIdx] as string, direction: expectedIdx > current ? "ahead" : "behind", muted: ticket.jiraMuted === status };
}

/** Config fields of the `tickets` kind (L147). */
export function ticketFields(): PanelField[] {
  return [
    { key: "layout", type: "enum", default: "columns", values: ["columns", "board", "list", "progress", "lanes", "compact"] },
    ticketPatternField(),
    { key: "autoMove", type: "boolean", default: true },
    { key: "readyLabel", type: "labels", default: [] },
    { key: "notesFolder", type: "folder", default: "" },
    notifyField(true),
  ];
}

export { AUTO_MOVE_RULES };
