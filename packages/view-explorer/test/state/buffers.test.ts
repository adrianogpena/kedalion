import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { JournalEntry } from "@kedalion/contract/explorer";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { createBuffers } from "../../src/state/buffers";
import type { ChangeEvent, FileRef, StateDeps } from "../../src/types";

const real = { setTimeout, clearTimeout, setInterval, clearInterval };
let timers = new Map<number, () => void>();

beforeEach(() => {
  timers = new Map();
  let next = 0;
  globalThis.setTimeout = ((fn: () => void) => (timers.set(++next, fn), next)) as never;
  globalThis.setInterval = (() => ++next) as never;
  globalThis.clearTimeout = ((id: number) => void timers.delete(id)) as never;
  globalThis.clearInterval = (() => {}) as never;
});
afterEach(() => Object.assign(globalThis, real));

const settle = () => new Promise<void>((r) => real.setTimeout(r, 0));
const fire = async () => {
  const due = [...timers.values()];
  timers.clear();
  for (const fn of due) fn();
  await settle();
};

const fail = (code: string) => new RpcError(400, "invalid", code, `failed: ${code}`);
const ref: FileRef = { project: "p1", path: "a.txt" };

function setup(settings: Record<string, unknown> = {}) {
  const disk = { text: "one\r\n", etag: "e1" };
  const calls: [string, any][] = [];
  const errors: Record<string, Error | undefined> = {};
  const gates: Record<string, Promise<void> | undefined> = {};
  const notices: string[] = [];
  let listener: (e: ChangeEvent) => void = () => {};
  let written = 1;
  let target: string | undefined = "C:/out/new.txt";
  let confirmed = true;
  const deps: StateDeps = {
    call: (async (name: string, input: any) => {
      calls.push([name, input]);
      await gates[name];
      const error = errors[name];
      if (error) throw error;
      if (name === "files.read") return { text: disk.text, encoding: "utf8", eol: "CRLF", etag: disk.etag, hash: "h1", size: 5, mtime: 1, truncated: false };
      if (name === "files.stat") return { etag: disk.etag };
      if (name === "files.saveNew") return { path: input.target ?? input.path, etag: "n1" };
      if (name.startsWith("explorer.journal")) return { ok: true, entries: [] };
      return { name: "a.txt", kind: "file", size: 9, mtime: 2, etag: `w${written++}` };
    }) as never,
    stream: async () => {},
    onTopic: () => () => {},
    setting: ((key: string) => ({ "explorer.autoSave": "off", ...settings })[key]) as never,
    ask: { confirm: async () => ({ ok: confirmed }), file: async () => target },
    notify: { notice: (t) => void notices.push(t), errorBar: () => {} },
    now: () => 100,
  };
  const buffers = createBuffers(deps, {
    changes: { on: (fn) => ((listener = fn), () => {}), own: () => {} },
    projects: {
      list: signal([{ id: "p1", path: "C:/p", name: "P", position: 0 }]),
      locate: (abs) => (abs.startsWith("C:/p/") ? { project: "p1", path: abs.slice(5) } : undefined),
    },
  });
  return {
    buffers,
    disk,
    calls,
    errors,
    gates,
    notices,
    named: (name: string) => calls.filter(([n]) => n === name).map(([, input]) => input),
    change: async (kind: "changed" | "deleted" | "renamed", more: { from?: string; to?: string } = {}) => {
      listener({ project: "p1", changes: [{ path: more.to ?? "a.txt", kind, ...more }], reload: false });
      await settle();
    },
    target: (v: string | undefined) => (target = v),
    confirm: (v: boolean) => (confirmed = v),
    async opened(tab = "t1") {
      const b = buffers.open(ref, tab);
      await settle();
      return b;
    },
  };
}

describe("loading and saving", () => {
  test("a file opens with \\n line ends and saves with its own", async () => {
    const s = setup({ "explorer.trimTrailingWhitespace": true, "explorer.insertFinalNewline": true });
    const b = await s.opened();
    expect([b.status.get(), b.text.get(), b.dirty.get()]).toEqual(["ready", "one\n", false]);
    b.edit("two  ");
    expect(b.dirty.get()).toBe(true);
    expect(await b.save()).toEqual({ ok: true });
    expect(s.named("files.write")[0]).toEqual({ root: "p1", path: "a.txt", text: "two\r\n", encoding: "utf8", expected: { etag: "e1", hash: "h1" } });
    expect([b.text.get(), b.dirty.get(), b.revision.get()]).toEqual(["two\n", false, 2]);
    b.setEol("LF");
    expect(b.dirty.get()).toBe(true);
    await b.save({ overwrite: true, unlock: true });
    expect(s.named("files.write")[1]).toEqual({ root: "p1", path: "a.txt", text: "two\n", encoding: "utf8", unlock: true });
  });

  test("text typed during a save stays, and a second save is busy", async () => {
    const s = setup();
    const b = await s.opened();
    let open!: () => void;
    s.gates["files.write"] = new Promise<void>((r) => (open = r));
    b.edit("two");
    const first = b.save();
    b.edit("three");
    expect(await b.save()).toEqual({ ok: false, reason: "busy" });
    open();
    expect(await first).toEqual({ ok: true });
    expect([b.text.get(), b.dirty.get()]).toEqual(["three", true]);
    await b.save();
    expect(s.named("files.write")[1].expected).toEqual({ etag: "w1", hash: "" });
  });

  test("each refusal shows in the tab", async () => {
    const s = setup();
    const b = await s.opened();
    b.edit("two");
    for (const [code, banner] of [["fileChanged", "stale"], ["fileReadOnly", "readOnly"], ["fileNotFound", "deleted"]] as const) {
      b.banner.set(undefined);
      s.errors["files.write"] = fail(code);
      expect(await b.save()).toEqual({ ok: false, reason: "banner" });
      expect(b.banner.get()).toBe(banner);
    }
    expect(await b.save()).toEqual({ ok: false, reason: "banner" });
    s.errors["files.write"] = fail("unencodable");
    b.banner.set(undefined);
    expect(await b.save()).toEqual({ ok: false, reason: "error", text: "failed: unencodable" });
    expect(b.error.get()?.code).toBe("unencodable");
    s.errors["files.write"] = undefined;
    b.banner.set("deleted");
    await b.save({ recreate: true });
    expect(s.named("files.create")[0]).toEqual({ root: "p1", path: "a.txt", kind: "file", text: "two" });
    expect([b.banner.get(), b.dirty.get()]).toEqual([undefined, false]);
  });

  test("auto-save waits for the delay and never writes past a banner", async () => {
    const s = setup({ "explorer.autoSave": "afterDelay" });
    const b = await s.opened();
    b.edit("two");
    expect(s.named("files.write")).toHaveLength(0);
    await fire();
    expect(s.named("files.write")).toHaveLength(1);
    b.edit("three");
    b.banner.set("changed");
    await fire();
    expect(s.named("files.write")).toHaveLength(1);
    s.buffers.openUntitled("u1", { lang: "text" }).edit("x");
    await fire();
    expect(s.named("files.saveNew")).toHaveLength(0);
  });

  test("onFocusChange saves on blur only", async () => {
    const s = setup({ "explorer.autoSave": "onFocusChange" });
    const b = await s.opened();
    b.edit("two");
    await fire();
    expect(s.named("files.write")).toHaveLength(0);
    s.buffers.blurred();
    await settle();
    expect(s.named("files.write")).toHaveLength(1);
  });
});

describe("disk changes", () => {
  test("a clean buffer reloads, its own write is ignored, a dirty one is marked", async () => {
    const s = setup();
    const b = await s.opened();
    s.disk.text = "new";
    s.disk.etag = "e2";
    await s.change("changed");
    expect([b.text.get(), b.banner.get()]).toEqual(["new", undefined]);
    b.edit("mine");
    await b.save();
    s.disk.etag = "w1";
    await s.change("changed");
    expect(s.named("files.read")).toHaveLength(2);
    b.edit("draft");
    s.disk.etag = "e3";
    await s.change("changed");
    expect([b.text.get(), b.banner.get()]).toEqual(["draft", "changed"]);
  });

  test("a deleted file keeps the tab clean; a rename is followed", async () => {
    const s = setup();
    const b = await s.opened();
    s.errors["files.stat"] = fail("fileNotFound");
    await s.change("deleted");
    expect([b.banner.get(), b.dirty.get()]).toEqual(["deleted", false]);
    s.errors["files.stat"] = undefined;
    await s.change("renamed", { from: "a.txt", to: "b.txt" });
    expect([b.key.get(), b.ref.get()?.path]).toEqual(["p1:b.txt", "b.txt"]);
  });

  test("reload asks before it drops a draft", async () => {
    const s = setup();
    const b = await s.opened();
    b.edit("draft");
    s.confirm(false);
    expect(await b.reload()).toBe(false);
    expect(b.text.get()).toBe("draft");
    s.confirm(true);
    expect(await b.reload()).toBe(true);
    expect([b.text.get(), b.dirty.get()]).toEqual(["one\n", false]);
  });
});

describe("holders and untitled", () => {
  test("two holders share one buffer; the journal row follows the first", async () => {
    const s = setup();
    const b = await s.opened("t1");
    expect(s.buffers.open(ref, "t2")).toBe(b);
    expect(s.buffers.holders(b)).toEqual(["t1", "t2"]);
    b.edit("two");
    await s.buffers.flush();
    s.buffers.release("t1");
    await settle();
    expect(s.calls.slice(-2).map(([n, i]) => [n, i.tabId])).toEqual([["explorer.journal.delete", "t1"], ["explorer.journal.put", "t2"]]);
    s.buffers.release("t2");
    await settle();
    expect(s.named("explorer.journal.delete")[1]).toEqual({ tabId: "t2" });
    expect(s.buffers.of("t2")).toBeUndefined();
  });

  test("an untitled save inside a project becomes that file; outside it keeps the target", async () => {
    const s = setup();
    const saved: unknown[] = [];
    s.buffers.onSavedAs((...args) => void saved.push(args));
    const inside = s.buffers.openUntitled("u1", { lang: "sql" });
    inside.edit("select 1");
    expect(s.buffers.counts()).toEqual({ unsaved: 0, untitled: 1 });
    s.target("C:/p/q.sql");
    expect(await inside.save()).toEqual({ ok: true });
    expect([inside.key.get(), inside.untitled.get(), inside.dirty.get()]).toEqual(["p1:q.sql", undefined, false]);
    expect(saved).toEqual([["u1", "C:/p/q.sql", { project: "p1", path: "q.sql" }]]);
    expect(s.notices).toEqual(["Saved to C:/p/q.sql"]);

    const outside = s.buffers.openUntitled("u2", { lang: "text" });
    outside.edit("x");
    s.target(undefined);
    expect(await outside.save()).toEqual({ ok: false, reason: "cancelled" });
    s.target("C:/out/new.txt");
    await outside.save();
    expect(outside.untitled.get()).toEqual({ lang: "text", target: "C:/out/new.txt", saved: true });
    outside.edit("y");
    await outside.save();
    expect(s.named("files.saveNew").at(-1)).toEqual({ text: "y", encoding: "utf8", eol: "LF", path: "C:/out/new.txt" });
  });
});

describe("restore", () => {
  const row: JournalEntry = { tabId: "old", project: "p1", path: "a.txt", baseEtag: "e1", draft: "draft", savedAt: 5 };

  test("the same etag gives a dirty buffer without a banner", async () => {
    const s = setup();
    const b = s.buffers.restore(row, "t1");
    await settle();
    expect([b.text.get(), b.dirty.get(), b.banner.get()]).toEqual(["draft", true, undefined]);
    await b.save();
    expect(s.named("files.write")[0].expected).toEqual({ etag: "e1", hash: "h1" });
  });

  test("another etag gives the stale banner and the old etag", async () => {
    const s = setup();
    const b = s.buffers.restore({ ...row, baseEtag: "e0" }, "t1");
    await settle();
    expect([b.dirty.get(), b.banner.get()]).toEqual([true, "stale"]);
    await b.save();
    expect(s.named("files.write")[0].expected).toEqual({ etag: "e0", hash: "" });
  });

  test("a vanished file becomes an untitled draft named after it", async () => {
    const s = setup({ "explorer.autoSave": "onFocusChange" });
    s.errors["files.read"] = fail("fileNotFound");
    const b = s.buffers.restore(row, "t1");
    await settle();
    expect(b.untitled.get()).toEqual({ lang: "text", target: "C:/p/a.txt", saved: false });
    expect([b.key.get(), b.ref.get(), b.dirty.get()]).toEqual(["untitled:t1", undefined, true]);
    s.buffers.blurred();
    await settle();
    expect(s.named("files.saveNew")).toHaveLength(0);
    await s.buffers.flush();
    expect(s.calls.slice(-2).map(([n, i]) => [n, i.tabId])).toEqual([["explorer.journal.delete", "old"], ["explorer.journal.put", "t1"]]);
  });
});
