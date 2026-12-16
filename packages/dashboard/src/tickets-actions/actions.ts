import { dashboardInvalid, dashboardNotFound } from "../base/errors";
import { TICKET_PATTERN_DEFAULT } from "../ext/g3";
import { githubPrActions } from "../ext/g8";
import { createTicketStore, moveTicket, normPodId, TICKET_LIMITS, type Ticket, type TicketBoard } from "../ext/g10";
import { jiraSearchKeys } from "../ext/g9";
import type { SourceAction, SourceCtx } from "../types";
import { expectedOf, fileRel, MAX_TEXT, NOTE_TEXTS, QUERY_TEXTS, readText, SAFE_KEY, stateOf, targetOf, TICKETS_ROOT_ID, writeText, type FileState } from "./files";
import { parseTemplates, readTemplates, writeTemplates } from "./templates";

interface TicketsConfig {
  ticketPattern?: unknown;
  autoMove?: unknown;
  notesFolder?: unknown;
}

const JIRA_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const notAKey = () => dashboardInvalid("Not a ticket key.");

const obj = (payload: unknown): Record<string, unknown> => (payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {});
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

function patternOf(config: TicketsConfig | null | undefined): string {
  return typeof config?.ticketPattern === "string" && config.ticketPattern ? config.ticketPattern : TICKET_PATTERN_DEFAULT;
}

/** The upper-cased ticket key at the start of `input`, or null. */
function extractKey(input: string, pattern: string): string | null {
  let re: RegExp;
  try {
    re = new RegExp(`^(?:${pattern})`, "i");
  } catch {
    re = new RegExp(`^(?:${TICKET_PATTERN_DEFAULT})`, "i");
  }
  const m = re.exec(input.trim());
  return m ? m[0].toUpperCase().slice(0, 100) : null;
}

const store = (ctx: SourceCtx) => createTicketStore(ctx.db);
const notFound = () => dashboardNotFound("The ticket was not found.");

function ticketIn(board: TicketBoard, id: unknown): Ticket {
  const t = board.tickets.find((x) => x.id === str(id, 100));
  if (!t) throw notFound();
  return t;
}

/** Runs `fn` on the ticket of `payload.id` inside one store transaction; returns a copy of the ticket afterwards. */
function mutate(ctx: SourceCtx, payload: unknown, fn: (t: Ticket, board: TicketBoard) => void): Ticket {
  const p = obj(payload);
  return store(ctx).update((board) => {
    const t = ticketIn(board, p.id);
    fn(t, board);
    return { ...t };
  });
}

/** The reference of an input: its digits; empty when there are none. */
const digitsOf = (input: string): string => /\d+/.exec(input)?.[0] ?? "";

function referenceFrom(pattern: string, texts: readonly string[]): string {
  let re: RegExp;
  try {
    re = new RegExp(pattern, "i");
  } catch {
    return "";
  }
  for (const text of texts) {
    const m = re.exec(text);
    if (m) return (m[1] ?? m[0]).slice(0, 200);
  }
  return "";
}

/** The reference found on the Jira issue of `key`: summary, parent summary, labels, linked-issue summaries. A failure is ignored. */
async function jiraReference(ctx: SourceCtx, key: string, pattern: string): Promise<string> {
  if (!JIRA_KEY.test(key) || !ctx.hasConnection("jira")) return "";
  try {
    const conn = await ctx.connection("jira");
    const [raw] = await jiraSearchKeys(ctx, conn, [key], ["summary", "parent", "labels", "issuelinks"]);
    if (!raw) return "";
    const f = raw.fields ?? {};
    const links: any[] = Array.isArray(f.issuelinks) ? f.issuelinks : [];
    return referenceFrom(pattern, [
      String(f.summary ?? ""),
      String(f.parent?.fields?.summary ?? ""),
      ...(Array.isArray(f.labels) ? f.labels.map(String) : []),
      ...links.flatMap((l) => [l?.outwardIssue?.fields?.summary, l?.inwardIssue?.fields?.summary]).filter((s): s is string => typeof s === "string"),
    ]);
  } catch {
    return "";
  }
}

async function ticketFile(ctx: SourceCtx, payload: unknown, config: TicketsConfig, kind: "notes" | "sql" | "rest", write: boolean): Promise<FileState> {
  const p = obj(payload);
  const ticket = ticketIn(store(ctx).read(), p.id);
  const notes = kind === "notes";
  if (!SAFE_KEY.test(ticket.key)) {
    if (!notes || write) throw notAKey();
    return { text: ticket.notes ?? "", exists: false, project: "", path: "" };
  }
  const name = notes ? `${ticket.key}.md` : `${kind}/${ticket.key}.${kind === "sql" ? "sql" : "curl"}`;
  const target = await targetOf(config, ctx, write);
  if (!target && ctx.ticketsRoot) {
    const dflt = { root: TICKETS_ROOT_ID, dir: "" };
    return stateOf(dflt, fileRel(dflt, name), notes ? (ticket.notes ?? "") : "", undefined);
  }
  if (!target) {
    if (!notes) throw dashboardInvalid("There is no tickets folder.");
    if (write) {
      const text = str(p.text, MAX_TEXT);
      mutate(ctx, { id: ticket.id }, (t) => void (t.notes = text || undefined));
      return { text, exists: false, project: "", path: "" };
    }
    return { text: ticket.notes ?? "", exists: false, project: "", path: "" };
  }
  const rel = fileRel(target, name);
  const texts = notes ? NOTE_TEXTS : QUERY_TEXTS;
  if (write) {
    const text = str(p.text, MAX_TEXT);
    await writeText(target, rel, text, expectedOf(p.expected), texts);
    if (notes && ticket.notes) mutate(ctx, { id: ticket.id }, (t) => void (t.notes = undefined));
    const found = await readText(target, rel, texts);
    return stateOf(target, rel, found?.text ?? text, found);
  }
  const found = await readText(target, rel, texts);
  return stateOf(target, rel, found ? found.text : notes ? (ticket.notes ?? "") : "", found);
}

function fileKind(payload: unknown): "sql" | "rest" {
  const kind = obj(payload).kind;
  if (kind !== "sql" && kind !== "rest") throw dashboardInvalid("The file kind must be sql or rest.");
  return kind;
}

async function removeTicket(id: unknown, config: TicketsConfig, ctx: SourceCtx): Promise<void> {
  const ticket = ticketIn(store(ctx).read(), id);
  if (ticket.notes && SAFE_KEY.test(ticket.key)) {
    const target = await targetOf(config, ctx, true);
    if (target) {
      const rel = fileRel(target, `${ticket.key}.md`);
      if (!(await readText(target, rel, NOTE_TEXTS))) await writeText(target, rel, ticket.notes, undefined, NOTE_TEXTS);
    }
  }
  store(ctx).update((board) => {
    const at = board.tickets.findIndex((t) => t.id === ticket.id);
    if (at < 0) return;
    board.tickets.splice(at, 1);
    for (const k of Object.keys(board.autoMoveMemory)) if (k.toUpperCase() === ticket.key.toUpperCase()) delete board.autoMoveMemory[k];
  });
}

export function ticketActions(): Record<string, SourceAction> {
  const { pr, rc } = githubPrActions();
  const actions: Record<string, SourceAction> = {
    pr,
    rc,
    async add(payload, config: TicketsConfig, ctx) {
      const p = obj(payload);
      const key = extractKey(str(p.key, 200), patternOf(config));
      if (!key) throw notAKey();
      const settings = ctx.settings().tickets;
      const status = settings.columns[0];
      if (status === undefined) throw dashboardInvalid("The board has no columns.");
      const description = str(p.description, TICKET_LIMITS.description);
      let reference = "";
      if (settings.referencePattern) {
        reference = digitsOf(str(p.reference, 50)).slice(0, 200);
        if (!reference) reference = await jiraReference(ctx, key, settings.referencePattern);
      }
      const autoMove = config?.autoMove !== false;
      return store(ctx).update((board) => {
        if (board.tickets.some((t) => t.key.toUpperCase() === key || t.aliases.some((a) => a.toUpperCase() === key))) {
          throw dashboardInvalid("The ticket is already on the board.");
        }
        if (board.tickets.length >= TICKET_LIMITS.tickets) throw dashboardInvalid("The board is full.");
        const order = board.tickets.reduce((n, t) => Math.max(n, t.order + 1), 0);
        const ticket: Ticket = { id: crypto.randomUUID(), key, description, status, autoMove, podLinks: [], aliases: [], order };
        if (reference) ticket.reference = reference;
        board.tickets.push(ticket);
        return { ...ticket };
      });
    },
    move(payload, _config, ctx) {
      const p = obj(payload);
      const status = str(p.status, 200);
      if (!status) throw dashboardInvalid("A column is required.");
      const index = typeof p.index === "number" && Number.isFinite(p.index) ? Math.trunc(p.index) : 0;
      return mutate(ctx, p, (t, board) => moveTicket(board, t.id, status, index, ctx.now()));
    },
    update(payload, _config, ctx) {
      const p = obj(payload);
      const withReference = !!ctx.settings().tickets.referencePattern;
      return mutate(ctx, p, (t) => {
        if ("description" in p) t.description = str(p.description, TICKET_LIMITS.description);
        if ("reference" in p && withReference) {
          const reference = digitsOf(str(p.reference, 50)).slice(0, 200);
          if (reference) t.reference = reference;
          else delete t.reference;
        }
        if (Array.isArray(p.aliases)) {
          const list = p.aliases.filter((a): a is string => typeof a === "string").map((a) => a.trim().slice(0, 100).toUpperCase());
          t.aliases = [...new Set(list.filter((a) => a && a !== t.key.toUpperCase()))].slice(0, TICKET_LIMITS.aliases);
        }
      });
    },
    async remove(payload, config: TicketsConfig, ctx) {
      await removeTicket(obj(payload).id, config, ctx);
      return null;
    },
    async "remove-many"(payload, config: TicketsConfig, ctx) {
      const ids = Array.isArray(obj(payload).ids) ? (obj(payload).ids as unknown[]) : [];
      const failed: string[] = [];
      for (const id of ids.slice(0, TICKET_LIMITS.tickets)) {
        try {
          await removeTicket(id, config, ctx);
        } catch (e) {
          failed.push(e instanceof Error ? e.message : String(e));
        }
      }
      if (failed.length) throw dashboardInvalid(failed[0]!);
      return null;
    },
    ignore(payload, config: TicketsConfig, ctx) {
      const key = extractKey(str(obj(payload).key, 200), patternOf(config));
      if (!key) throw notAKey();
      store(ctx).update((board) => {
        if (board.ignored.includes(key)) return;
        if (board.ignored.length >= TICKET_LIMITS.ignored) throw dashboardInvalid("The ignore list is full.");
        board.ignored.push(key);
      });
      return null;
    },
    unignore(payload, _config, ctx) {
      const key = str(obj(payload).key, 200).trim().toUpperCase();
      store(ctx).update((board) => {
        board.ignored = board.ignored.filter((k) => k.toUpperCase() !== key);
      });
      return null;
    },
    "link-key"(payload, config: TicketsConfig, ctx) {
      const key = str(obj(payload).key, 100).trim().toUpperCase();
      if (!key || (extractKey(key, patternOf(config)) !== key && !JIRA_KEY.test(key))) throw notAKey();
      return mutate(ctx, payload, (t) => {
        if (t.key.toUpperCase() === key || t.aliases.some((a) => a.toUpperCase() === key)) return;
        if (t.aliases.length >= TICKET_LIMITS.aliases) throw dashboardInvalid("The ticket has too many keys.");
        t.aliases = [...t.aliases, key];
      });
    },
    "link-pod"(payload, _config, ctx) {
      const p = obj(payload);
      const pod = normPodId(str(p.pod, 500));
      if (!pod) throw dashboardInvalid("Not a pod.");
      const on = p.linked !== false;
      return mutate(ctx, p, (t) => {
        const rest = t.podLinks.filter((x) => normPodId(x) !== pod);
        if (on && rest.length >= TICKET_LIMITS.links) throw dashboardInvalid("The ticket has too many pods.");
        t.podLinks = on ? [...rest, pod] : rest;
      });
    },
    "set-auto-move"(payload, _config, ctx) {
      const value = obj(payload).value;
      return mutate(ctx, payload, (t) => void (t.autoMove = typeof value === "boolean" ? value : null));
    },
    "set-auto-move-all"(payload, _config, ctx) {
      const value = obj(payload).value === true;
      return store(ctx).update((board) => {
        for (const t of board.tickets) t.autoMove = value;
        return board.tickets.length;
      });
    },
    "set-jira-muted"(payload, _config, ctx) {
      const value = str(obj(payload).value, 200);
      return mutate(ctx, payload, (t) => {
        if (value) t.jiraMuted = value;
        else delete t.jiraMuted;
      });
    },
    "notes-get": (payload, config: TicketsConfig, ctx) => ticketFile(ctx, payload, config, "notes", false),
    "notes-set": (payload, config: TicketsConfig, ctx) => ticketFile(ctx, payload, config, "notes", true),
    "file-get": (payload, config: TicketsConfig, ctx) => ticketFile(ctx, payload, config, fileKind(payload), false),
    "file-set": (payload, config: TicketsConfig, ctx) => ticketFile(ctx, payload, config, fileKind(payload), true),
    "templates-get": (_payload, _config, ctx) => readTemplates(ctx.db),
    "templates-set": (payload, _config, ctx) => writeTemplates(ctx.db, parseTemplates(obj(payload).templates)),
  };
  return actions;
}
