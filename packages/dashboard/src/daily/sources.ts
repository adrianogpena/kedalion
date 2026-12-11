import type { DashboardSource, PanelField, PanelKind, ResolvedConnection, SourceCtx } from "../types";
import {
  cleanLabel,
  cleanSnippetText,
  cleanTodoText,
  MAX_SCRATCH,
  MAX_SNIPPETS,
  MAX_TODOS,
  type Snippet,
  type Todo,
  type TodoData,
} from "./model";
import { addTask, closeTask, deleteTask, listTasks, reopenTask, renameTask } from "./todoist";

const str = (payload: unknown, key: string): string => {
  const v = ((payload ?? {}) as Record<string, unknown>)[key];
  return typeof v === "string" ? v : "";
};

const nextPosition = (ctx: SourceCtx, kind: string): number =>
  (ctx.db.get<{ p: number | null }>("SELECT MAX(position) AS p FROM daily WHERE kind = ?", [kind])?.p ?? -1) + 1;

// --- todo -----------------------------------------------------------------------------------

export const TODO_FIELDS: readonly PanelField[] = [{ key: "filter", type: "string", default: "", maxLength: 200 }];

interface TodoConfig {
  filter: string;
}

const localTodos = (ctx: SourceCtx): TodoData => ({
  items: ctx.db
    .all<{ id: string; text: string; done: number }>("SELECT id, text, done FROM daily WHERE kind = 'todo' ORDER BY position")
    .map((r): Todo => ({ id: r.id, text: r.text, done: r.done === 1 })),
  remote: false,
});

const remoteOf = (ctx: SourceCtx): Promise<ResolvedConnection> | undefined => (ctx.hasConnection("todoist") ? ctx.connection("todoist") : undefined);

async function todoData(config: TodoConfig, ctx: SourceCtx): Promise<TodoData> {
  const conn = await remoteOf(ctx);
  if (!conn) return localTodos(ctx);
  return { items: await listTasks(ctx, conn, config.filter.trim()), remote: true };
}

/** Runs the local edit in one transaction, or the Todoist call; returns the new data. */
function todoAction(
  local: (ctx: SourceCtx, payload: unknown) => void,
  remote: (ctx: SourceCtx, conn: ResolvedConnection, payload: unknown, config: TodoConfig) => Promise<unknown> | undefined,
) {
  return async (payload: unknown, config: TodoConfig, ctx: SourceCtx): Promise<TodoData> => {
    const conn = await remoteOf(ctx);
    if (!conn) ctx.db.transaction(() => local(ctx, payload));
    else await remote(ctx, conn, payload, config);
    return todoData(config, ctx);
  };
}

const idOf = (p: unknown) => str(p, "id");
const hasLocal = (ctx: SourceCtx, id: string) => id !== "" && ctx.db.get("SELECT 1 FROM daily WHERE kind = 'todo' AND id = ?", [id]) !== undefined;

export const todoSource: DashboardSource<TodoConfig, TodoData> = {
  id: "todo",
  fields: TODO_FIELDS,
  normalise: (c) => ({ ...c, filter: c.filter.trim() }),
  connections: ["todoist"],
  fetch: todoData,
  actions: {
    add: todoAction(
      (ctx, p) => {
        const text = cleanTodoText(str(p, "text"));
        const count = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM daily WHERE kind = 'todo'")?.n ?? 0;
        if (!text || count >= MAX_TODOS) return;
        ctx.db.run("INSERT INTO daily (kind, id, position, label, text, done) VALUES ('todo', ?, ?, '', ?, 0)", [crypto.randomUUID(), nextPosition(ctx, "todo"), text]);
      },
      async (ctx, conn, p, c) => {
        if (cleanTodoText(str(p, "text"))) await addTask(ctx, conn, str(p, "text"), c.filter);
      },
    ),
    toggle: todoAction(
      (ctx, p) => {
        if (hasLocal(ctx, idOf(p))) ctx.db.run("UPDATE daily SET done = 1 - done WHERE kind = 'todo' AND id = ?", [idOf(p)]);
      },
      async (ctx, conn, p) => {
        if (!idOf(p)) return;
        const reopen = ((p ?? {}) as { done?: unknown }).done === true;
        await (reopen ? reopenTask : closeTask)(ctx, conn, idOf(p));
      },
    ),
    edit: todoAction(
      (ctx, p) => {
        const text = cleanTodoText(str(p, "text"));
        if (text && hasLocal(ctx, idOf(p))) ctx.db.run("UPDATE daily SET text = ? WHERE kind = 'todo' AND id = ?", [text, idOf(p)]);
      },
      async (ctx, conn, p) => {
        if (idOf(p) && cleanTodoText(str(p, "text"))) await renameTask(ctx, conn, idOf(p), str(p, "text"));
      },
    ),
    remove: todoAction(
      (ctx, p) => void ctx.db.run("DELETE FROM daily WHERE kind = 'todo' AND id = ?", [idOf(p)]),
      async (ctx, conn, p) => {
        if (idOf(p)) await deleteTask(ctx, conn, idOf(p));
      },
    ),
    "clear-done": todoAction(
      (ctx) => void ctx.db.run("DELETE FROM daily WHERE kind = 'todo' AND done = 1"),
      () => undefined,
    ),
  },
};

// --- scratchpad -----------------------------------------------------------------------------

export interface ScratchData {
  text: string;
}

const scratchData = (ctx: SourceCtx): ScratchData => ({ text: ctx.db.get<{ text: string }>("SELECT text FROM daily WHERE kind = 'scratch' AND id = 'scratch'")?.text ?? "" });

export const scratchpadSource: DashboardSource<unknown, ScratchData> = {
  id: "scratchpad",
  fields: [],
  fetch: async (_c, ctx) => scratchData(ctx),
  actions: {
    save(p, _c, ctx) {
      const text = str(p, "text").slice(0, MAX_SCRATCH);
      ctx.db.transaction(() =>
        ctx.db.run(
          "INSERT INTO daily (kind, id, position, label, text, done) VALUES ('scratch', 'scratch', 0, '', ?, 0) ON CONFLICT (kind, id) DO UPDATE SET text = excluded.text",
          [text],
        ),
      );
      return scratchData(ctx);
    },
  },
};

// --- snippets -------------------------------------------------------------------------------

export interface SnippetData {
  items: Snippet[];
}

const snippetData = (ctx: SourceCtx): SnippetData => ({
  items: ctx.db.all<Snippet>("SELECT id, label, text FROM daily WHERE kind = 'snippet' ORDER BY position"),
});

const snippetInput = (p: unknown): { label: string; text: string } | undefined => {
  const label = cleanLabel(str(p, "label"));
  const text = cleanSnippetText(str(p, "text"));
  return label && text.trim() ? { label, text } : undefined;
};

export const snippetsSource: DashboardSource<unknown, SnippetData> = {
  id: "snippets",
  fields: [],
  fetch: async (_c, ctx) => snippetData(ctx),
  actions: {
    add(p, _c, ctx) {
      const s = snippetInput(p);
      if (s)
        ctx.db.transaction(() => {
          const n = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM daily WHERE kind = 'snippet'")?.n ?? 0;
          if (n < MAX_SNIPPETS) ctx.db.run("INSERT INTO daily (kind, id, position, label, text, done) VALUES ('snippet', ?, ?, ?, ?, 0)", [crypto.randomUUID(), nextPosition(ctx, "snippet"), s.label, s.text]);
        });
      return snippetData(ctx);
    },
    edit(p, _c, ctx) {
      const s = snippetInput(p);
      if (s && str(p, "id")) ctx.db.transaction(() => ctx.db.run("UPDATE daily SET label = ?, text = ? WHERE kind = 'snippet' AND id = ?", [s.label, s.text, str(p, "id")]));
      return snippetData(ctx);
    },
    remove(p, _c, ctx) {
      ctx.db.transaction(() => ctx.db.run("DELETE FROM daily WHERE kind = 'snippet' AND id = ?", [str(p, "id")]));
      return snippetData(ctx);
    },
  },
};

// --- focus timer ----------------------------------------------------------------------------

export const focusTimerSource: DashboardSource = {
  id: "focus-timer",
  fields: [],
  actions: {
    done(_p, _c, ctx) {
      ctx.notify({ title: "Focus timer", body: "Time is up." });
      return null;
    },
  },
};

// --- kinds ----------------------------------------------------------------------------------

export const dailyPanelKinds: PanelKind[] = [
  { id: "todo", category: "daily", size: { w: 6, h: 12, minW: 2, minH: 5 }, fields: TODO_FIELDS, source: "todo", allowMultiple: false },
  { id: "scratchpad", category: "daily", size: { w: 8, h: 10, minW: 2, minH: 4 }, fields: [], source: "scratchpad", allowMultiple: false },
  { id: "snippets", category: "daily", size: { w: 6, h: 10, minW: 2, minH: 5 }, fields: [], source: "snippets", allowMultiple: false },
  { id: "focus-timer", category: "daily", size: { w: 6, h: 8, minW: 2, minH: 5 }, fields: [], pauseOffscreen: false, allowMultiple: false },
];
