import { sourceFetch } from "../base/errors";
import type { ResolvedConnection, SourceCtx } from "../types";
import { cleanTodoText, filterIsToday, MAX_TODOS, type Todo } from "./model";

type Net = Pick<SourceCtx, "fetch" | "signal" | "now">;

interface ApiTask {
  id?: unknown;
  content?: unknown;
  priority?: unknown;
  project_id?: unknown;
  labels?: unknown;
  due?: { date?: unknown } | null;
}

const idPath = (id: string) => encodeURIComponent(id);
const json = (c: ResolvedConnection) => ({ ...c.headers, "Content-Type": "application/json" });

/** Project names by id; empty when the lookup fails, so tasks still show without them. */
async function projectNames(ctx: Net, c: ResolvedConnection): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const res = await sourceFetch(ctx, `${c.baseUrl}/projects?limit=200`, { headers: c.headers });
    const body = (await res.json().catch(() => ({}))) as { results?: { id?: unknown; name?: unknown }[] };
    for (const p of body.results ?? []) if (typeof p.id === "string" && typeof p.name === "string") names.set(p.id, p.name);
  } catch (err) {
    if (ctx.signal?.aborted) throw err;
  }
  return names;
}

function toTodo(t: ApiTask, projects: Map<string, string>): Todo | undefined {
  if (typeof t.id !== "string" || typeof t.content !== "string") return undefined;
  const todo: Todo = { id: t.id, text: t.content.slice(0, 200), done: false };
  if (typeof t.due?.date === "string") todo.due = t.due.date;
  if (t.priority === 2 || t.priority === 3 || t.priority === 4) todo.priority = t.priority;
  const project = typeof t.project_id === "string" ? projects.get(t.project_id) : undefined;
  if (project) todo.project = project;
  const labels = Array.isArray(t.labels) ? t.labels.filter((l): l is string => typeof l === "string") : [];
  if (labels.length) todo.labels = labels;
  return todo;
}

/** The open tasks, all or those matching a Todoist `filter`. */
export async function listTasks(ctx: Net, c: ResolvedConnection, filter: string): Promise<Todo[]> {
  const url = new URL(`${c.baseUrl}/tasks${filter ? "/filter" : ""}`);
  url.searchParams.set("limit", String(MAX_TODOS));
  if (filter) url.searchParams.set("query", filter);
  const [res, projects] = await Promise.all([sourceFetch(ctx, url.href, { headers: c.headers }), projectNames(ctx, c)]);
  const body = (await res.json().catch(() => ({}))) as { results?: ApiTask[] };
  const todos: Todo[] = [];
  for (const t of body.results ?? []) {
    const todo = toTodo(t, projects);
    if (todo) todos.push(todo);
  }
  return todos;
}

/** Quick add (natural language); a task without a due date in a filter on today is made due today. */
export async function addTask(ctx: Net, c: ResolvedConnection, text: string, filter: string): Promise<void> {
  const res = await sourceFetch(ctx, `${c.baseUrl}/tasks/quick`, { method: "POST", headers: json(c), body: JSON.stringify({ text: cleanTodoText(text) }) });
  if (!filterIsToday(filter)) return;
  const task = (await res.json().catch(() => ({}))) as ApiTask;
  if (typeof task.id === "string" && !task.due) {
    await sourceFetch(ctx, `${c.baseUrl}/tasks/${idPath(task.id)}`, { method: "POST", headers: json(c), body: JSON.stringify({ due_string: "today" }) });
  }
}

export const renameTask = (ctx: Net, c: ResolvedConnection, id: string, text: string): Promise<unknown> =>
  sourceFetch(ctx, `${c.baseUrl}/tasks/${idPath(id)}`, { method: "POST", headers: json(c), body: JSON.stringify({ content: cleanTodoText(text) }) });

export const closeTask = (ctx: Net, c: ResolvedConnection, id: string): Promise<unknown> =>
  sourceFetch(ctx, `${c.baseUrl}/tasks/${idPath(id)}/close`, { method: "POST", headers: c.headers });

export const reopenTask = (ctx: Net, c: ResolvedConnection, id: string): Promise<unknown> =>
  sourceFetch(ctx, `${c.baseUrl}/tasks/${idPath(id)}/reopen`, { method: "POST", headers: c.headers });

export const deleteTask = (ctx: Net, c: ResolvedConnection, id: string): Promise<unknown> =>
  sourceFetch(ctx, `${c.baseUrl}/tasks/${idPath(id)}`, { method: "DELETE", headers: c.headers });
