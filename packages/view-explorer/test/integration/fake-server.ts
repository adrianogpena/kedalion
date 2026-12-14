import type { JournalEntry, Project } from "@kedalion/contract/explorer";
import { RpcError } from "../../../ui/src/core/rpc";
import type { UiStateIo } from "../../src/state/ui";
import type { ConfirmResult } from "../../../ui/src/core/services";
import type { StateDeps } from "../../src/types";

interface FakeFile {
  text: string;
  etag: string;
}

/** Replaces the global timers with a clock the test moves. */
export function fakeTimers() {
  const real = { setTimeout, clearTimeout, setInterval, clearInterval };
  const timers = new Map<number, { at: number; every?: number; fn: () => void }>();
  let now = 0;
  let next = 0;
  const add = (fn: () => void, ms: number, every?: number) => (timers.set(++next, { at: now + ms, every, fn }), next);
  const settle = () => new Promise<void>((r) => real.setTimeout(r, 0));

  return {
    settle,
    install() {
      timers.clear();
      now = 0;
      globalThis.setTimeout = ((fn: () => void, ms = 0) => add(fn, ms)) as never;
      globalThis.setInterval = ((fn: () => void, ms = 0) => add(fn, ms, ms)) as never;
      globalThis.clearTimeout = ((id: number) => void timers.delete(id)) as never;
      globalThis.clearInterval = globalThis.clearTimeout as never;
    },
    restore: () => void Object.assign(globalThis, real),
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, t] = due;
        now = t.at;
        if (t.every) t.at += t.every;
        else timers.delete(id);
        t.fn();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}

/** The routes the state calls, in memory; it keeps its data over several states. */
export function fakeServer() {
  const projects: Project[] = [{ id: "p1", path: "C:/p", name: "P", position: 0 }];
  const files = new Map<string, FakeFile>([
    ["p1:a.txt", { text: "one\n", etag: "e1" }],
    ["p1:b.txt", { text: "two\n", etag: "e2" }],
  ]);
  const journal = new Map<string, { key: string; entry: JournalEntry }>();
  const uiState = new Map<string, unknown>();
  const topics = new Map<string, Set<(data: unknown) => void>>();
  const errors: string[] = [];
  const asked: string[] = [];
  let layout: unknown = null;
  let version = 10;
  let answer: ConfirmResult = { ok: true };

  const fail = (code: string) => new RpcError(400, "invalid", code, `failed: ${code}`);
  const read = (root: string, path: string) => {
    const f = files.get(`${root}:${path}`);
    if (!f) throw fail("fileNotFound");
    return f;
  };
  const publish = () => topics.get("projects")?.forEach((fn) => fn([...projects]));

  async function handle(name: string, input: any): Promise<unknown> {
    switch (name) {
      case "projects.list":
        return { projects: [...projects] };
      case "projects.delete": {
        projects.splice(
          projects.findIndex((p) => p.id === input.id),
          1,
        );
        publish();
        return { ok: true };
      }
      case "explorer.layout.get":
        return { json: structuredClone(layout) };
      case "explorer.layout.set":
        layout = structuredClone(input.json);
        return { ok: true };
      case "explorer.journal.list":
        return { entries: [...journal.values()].map((r) => structuredClone(r.entry)) };
      case "explorer.journal.put": {
        // Rows are keyed by file, like the server's.
        const e = input.entry as JournalEntry;
        const key = e.project !== undefined ? `${e.project}:${e.path}` : `untitled:${input.tabId}`;
        for (const [tabId, row] of journal) if (tabId === input.tabId || row.key === key) journal.delete(tabId);
        journal.set(input.tabId, { key, entry: structuredClone(e) });
        return { ok: true };
      }
      case "explorer.journal.delete":
        journal.delete(input.tabId);
        return { ok: true };
      case "files.read": {
        const f = read(input.root, input.path);
        return { text: f.text, encoding: "utf8", eol: "LF", etag: f.etag, hash: "h", size: f.text.length, mtime: 1, truncated: false };
      }
      case "files.list":
        return { entries: [], truncated: false };
      case "files.stat":
        return { etag: read(input.root, input.path).etag };
      case "files.write": {
        const f = read(input.root, input.path);
        if (input.expected && input.expected.etag !== f.etag) throw fail("fileChanged");
        f.text = input.text;
        f.etag = `e${++version}`;
        return { name: input.path, kind: "file", size: f.text.length, mtime: 2, etag: f.etag };
      }
      default:
        throw new Error(`No fake route ${name}`);
    }
  }

  const io: UiStateIo = {
    load: async (key) => uiState.get(key),
    save: (key, value) => void uiState.set(key, value),
    flush: async () => {},
  };

  const deps = (settings: Record<string, unknown> = {}): StateDeps => ({
    call: handle as never,
    stream: async () => {},
    onTopic(name, fn) {
      const set = topics.get(name) ?? new Set();
      topics.set(name, set.add(fn));
      return () => void set.delete(fn);
    },
    setting: ((key: string) => ({ "explorer.autoSave": "off", ...settings })[key]) as never,
    ask: {
      confirm: async (opts) => (asked.push(opts.title), answer),
      file: async () => undefined,
    },
    notify: { notice: () => {}, errorBar: (_scope: string, text: string) => void errors.push(text) },
    now: () => 100,
  });

  return {
    deps,
    io,
    files,
    journal,
    errors,
    asked,
    layout: () => layout,
    answer: (a: ConfirmResult) => (answer = a),
    removeElsewhere(id: string) {
      projects.splice(
        projects.findIndex((p) => p.id === id),
        1,
      );
      publish();
    },
  };
}
