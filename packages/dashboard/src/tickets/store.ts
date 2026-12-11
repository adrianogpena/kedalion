import type { Db } from "@kedalion/core";
import { normPodId } from "./pod-id";
import { AUTO_MOVE_RULES, type AutoMoveRule, type Ticket, type TicketBoard, type TicketStore, TICKET_LIMITS } from "./types";

interface Row {
  id: string;
  kind: string;
  key: string;
  position: number;
  body: string;
}
/** What a row is written as; compared to find the changed rows. */
interface Out {
  kind: "ticket" | "memory" | "ignored";
  key: string;
  position: number;
  body: string;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strings = (v: unknown, max: number, itemMax: number, map: (s: string) => string = (s) => s): string[] =>
  Array.isArray(v)
    ? [...new Set(v.filter((x): x is string => typeof x === "string" && !!x).map((x) => map(x.slice(0, itemMax))))].slice(0, max)
    : [];

function object(body: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(body);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function parseTicket(row: Row): Ticket | undefined {
  const o = object(row.body);
  if (!o || !row.id || !row.key || typeof o.status !== "string") return undefined;
  const t: Ticket = {
    id: row.id,
    key: row.key.slice(0, 100),
    description: str(o.description, TICKET_LIMITS.description),
    status: o.status.slice(0, 200),
    autoMove: typeof o.autoMove === "boolean" ? o.autoMove : null,
    podLinks: strings(o.podLinks, TICKET_LIMITS.links, 500, normPodId),
    aliases: strings(o.aliases, TICKET_LIMITS.aliases, 100),
    order: Number.isFinite(row.position) ? row.position : 0,
  };
  if (typeof o.reference === "string" && o.reference) t.reference = o.reference.slice(0, 200);
  if (typeof o.notes === "string" && o.notes) t.notes = o.notes.slice(0, TICKET_LIMITS.notes);
  const movedAt = num(o.movedAt);
  if (movedAt !== undefined) t.movedAt = movedAt;
  const autoMovedAt = num(o.autoMovedAt);
  if (autoMovedAt !== undefined) t.autoMovedAt = autoMovedAt;
  if (typeof o.jiraMuted === "string" && o.jiraMuted) t.jiraMuted = o.jiraMuted.slice(0, 200);
  return t;
}

function ticketOut(t: Ticket): Out {
  const body = {
    description: t.description,
    ...(t.reference ? { reference: t.reference } : {}),
    status: t.status,
    autoMove: t.autoMove,
    podLinks: t.podLinks,
    aliases: t.aliases,
    ...(t.notes ? { notes: t.notes } : {}),
    ...(t.movedAt !== undefined ? { movedAt: t.movedAt } : {}),
    ...(t.autoMovedAt !== undefined ? { autoMovedAt: t.autoMovedAt } : {}),
    ...(t.jiraMuted ? { jiraMuted: t.jiraMuted } : {}),
  };
  return { kind: "ticket", key: t.key, position: t.order, body: JSON.stringify(body) };
}

const sig = (o: Out): string => `${o.kind}\u0000${o.key}\u0000${o.position}\u0000${o.body}`;

/** The board of the stored rows, the rows' signatures by id and the ids of rows that did not parse or exceed a limit (never touched). */
function load(db: Db): { board: TicketBoard; seen: Map<string, string>; untouchable: Set<string> } {
  const rows = db.all<Row>("SELECT id, kind, key, position, body FROM ticket ORDER BY position, rowid");
  const board: TicketBoard = { tickets: [], autoMoveMemory: {}, ignored: [] };
  const untouchable = new Set<string>();
  const seen = new Map<string, string>();
  for (const row of rows) {
    if (row.kind === "ticket") {
      const t = board.tickets.length < TICKET_LIMITS.tickets ? parseTicket(row) : undefined;
      if (!t) untouchable.add(row.id);
      else board.tickets.push(t);
    } else if (row.kind === "memory") {
      const prefix = "memory:";
      const key = row.id.startsWith(prefix) ? row.id.slice(prefix.length) : "";
      const v: unknown = (() => {
        try {
          return JSON.parse(row.body);
        } catch {
          return undefined;
        }
      })();
      if (!key || !Array.isArray(v)) untouchable.add(row.id);
      else {
        const rules = [...new Set(v.filter((x): x is AutoMoveRule => AUTO_MOVE_RULES.includes(x as AutoMoveRule)))].slice(0, TICKET_LIMITS.rules);
        board.autoMoveMemory[key.slice(0, 100)] = rules;
      }
    } else if (row.kind === "ignored") {
      const key = row.id.startsWith("ignored:") ? row.id.slice("ignored:".length) : "";
      if (!key || board.ignored.length >= TICKET_LIMITS.ignored || board.ignored.includes(key.slice(0, 100))) untouchable.add(row.id);
      else board.ignored.push(key.slice(0, 100));
    } else untouchable.add(row.id);
  }
  board.tickets.sort((a, b) => a.order - b.order);
  for (const [id, o] of outs(board)) seen.set(id, sig(o));
  return { board, seen, untouchable };
}

function outs(board: TicketBoard): Map<string, Out> {
  const m = new Map<string, Out>();
  for (const t of board.tickets) m.set(t.id, ticketOut(t));
  for (const [key, rules] of Object.entries(board.autoMoveMemory)) {
    m.set(`memory:${key}`, { kind: "memory", key, position: 0, body: JSON.stringify(rules.slice(0, TICKET_LIMITS.rules)) });
  }
  for (const key of board.ignored.slice(0, TICKET_LIMITS.ignored)) m.set(`ignored:${key}`, { kind: "ignored", key, position: 0, body: "" });
  return m;
}

export function createTicketStore(db: Db): TicketStore {
  return {
    read: () => load(db).board,
    update<T>(fn: (board: TicketBoard) => T): T {
      return db.transaction(() => {
        const { board, seen, untouchable } = load(db);
        const result = fn(board);
        const next = outs(board);
        for (const id of seen.keys()) {
          if (!next.has(id) && !untouchable.has(id)) db.run("DELETE FROM ticket WHERE id = ?", [id]);
        }
        for (const [id, o] of next) {
          if (untouchable.has(id) || seen.get(id) === sig(o)) continue;
          db.run(
            "INSERT INTO ticket (id, kind, key, position, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, key = excluded.key, position = excluded.position, body = excluded.body",
            [id, o.kind, o.key, o.position, o.body],
          );
        }
        return result;
      });
    },
  };
}

/** Keys and aliases of every ticket, upper-cased; undefined when the board cannot be read. */
export function boardKeys(db: Db): Set<string> | undefined {
  try {
    const out = new Set<string>();
    for (const row of db.all<{ key: string; body: string }>("SELECT key, body FROM ticket WHERE kind = 'ticket'")) {
      if (row.key) out.add(row.key.toUpperCase());
      const o = object(row.body);
      for (const a of strings(o?.aliases, TICKET_LIMITS.aliases, 100)) out.add(a.toUpperCase());
    }
    return out;
  } catch {
    return undefined;
  }
}
