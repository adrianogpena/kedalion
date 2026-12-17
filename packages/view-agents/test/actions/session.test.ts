import { describe, expect, test } from "bun:test";
import { sessionActions } from "../../src/actions/session";
import { harness, session } from "./fixtures";

const labels = (h: ReturnType<typeof harness>, id: string): string[] => sessionActions(h.ctx).menuFor([id]).map((m) => m.id);

describe("new folder", () => {
  test("creates a folder with the typed name", async () => {
    const h = harness([]);
    const res = await sessionActions(h.ctx, { promptText: async () => "  Work " }).run("newFolder", []);
    expect(res.ok).toBe(true);
    expect(h.patches).toEqual([{ op: "folderCreate", name: "Work" }]);
  });

  test("a cancelled prompt creates nothing", async () => {
    const h = harness([]);
    await sessionActions(h.ctx, { promptText: async () => null }).run("newFolder", []);
    expect(h.patches).toEqual([]);
  });
});

describe("folder rename key", () => {
  test("rename on a folder row renames the folder", async () => {
    const h = harness([], {}, { folders: [{ id: "f1", name: "Work", items: [] }] } as never);
    const res = await sessionActions(h.ctx, { promptText: async () => "Play" }).run("rename", ["folder:f1"]);
    expect(res.ok).toBe(true);
    expect(h.patches).toEqual([{ op: "folderRename", id: "f1", name: "Play" }]);
  });
});

describe("move picker", () => {
  const folderTree = (items: string[]) => ({ folders: [{ id: "f1", name: "Work", items }] }) as never;

  test("moves the project into the picked folder", async () => {
    const h = harness([], {}, folderTree([]));
    const res = await sessionActions(h.ctx, { pickChoice: async () => "f1" }).run("pickFolder", ["project:p1"]);
    expect(res.ok).toBe(true);
    expect(h.patches).toEqual([{ op: "moveToFolder", keys: ["p1"], folder: "f1" }]);
  });

  test("top level moves the project out", async () => {
    const h = harness([], {}, folderTree(["p1"]));
    await sessionActions(h.ctx, { pickChoice: async () => "" }).run("pickFolder", ["project:p1"]);
    expect(h.patches).toEqual([{ op: "moveToFolder", keys: ["p1"] }]);
  });

  test("the cursor starts on the current folder, also for a node with an account", async () => {
    const h = harness([], {}, folderTree(["p1"]));
    let at = -1;
    await sessionActions(h.ctx, { pickChoice: async (_t, _c, cur) => ((at = cur ?? -1), null) }).run("pickFolder", ["project:p1\u0000acc"]);
    expect(at).toBe(1);
  });

  test("a cancelled picker moves nothing", async () => {
    const h = harness([], {}, folderTree([]));
    await sessionActions(h.ctx, { pickChoice: async () => null }).run("pickFolder", ["project:p1"]);
    expect(h.patches).toEqual([]);
  });

  test("a session row resolves to its project", async () => {
    const h = harness([session({ id: "a", project: "p9" })], {}, folderTree([]));
    await sessionActions(h.ctx, { pickChoice: async () => "f1" }).run("pickFolder", ["a"]);
    expect(h.patches).toEqual([{ op: "moveToFolder", keys: ["p9"], folder: "f1" }]);
  });

  test("nothing selected is refused", async () => {
    const h = harness([], {}, folderTree([]));
    const res = await sessionActions(h.ctx, { pickChoice: async () => "f1" }).run("pickFolder", []);
    expect(res.ok).toBe(false);
    expect(h.patches).toEqual([]);
  });
});

describe("menuFor per status", () => {
  test("a stopped session offers start and delete, not stop", () => {
    const h = harness([session({ id: "a", status: "stopped" })]);
    const ids = labels(h, "a");
    expect(ids).toContain("start");
    expect(ids).toContain("delete");
    expect(ids).not.toContain("stop");
    expect(ids).not.toContain("restart");
  });

  test("a live session offers stop and restart, not start or delete", () => {
    const h = harness([session({ id: "a", status: "running", live: true })]);
    const ids = labels(h, "a");
    expect(ids).toContain("stop");
    expect(ids).toContain("restart");
    expect(ids).not.toContain("start");
    expect(ids).not.toContain("delete");
    expect(ids).not.toContain("markUnread");
  });

  test("an external session offers take over and stop, not restart", () => {
    const h = harness([session({ id: "a", external: true, live: false })]);
    const ids = labels(h, "a");
    expect(ids).toContain("takeover");
    expect(ids).toContain("stop");
    expect(ids).not.toContain("restart");
    expect(ids).not.toContain("delete");
  });

  test("a hanging session offers close", () => {
    const h = harness([session({ id: "a", hanging: true })]);
    const ids = labels(h, "a");
    expect(ids[0]).toBe("close");
    expect(ids).not.toContain("start");
  });

  test("done session offers mark read, an idle one mark unread", () => {
    const h = harness([session({ id: "a", status: "done", live: true }), session({ id: "b", status: "idle", live: true })]);
    expect(labels(h, "a")).toContain("markRead");
    expect(labels(h, "b")).toContain("markUnread");
  });

  test("archived session offers unarchive", () => {
    const h = harness([session({ id: "a", archived: true })]);
    const item = sessionActions(h.ctx).menuFor(["a"]).find((m) => m.id === "archive");
    expect(item?.label).toBe("Unarchive");
  });

  test("several sessions give the batch menu", () => {
    const h = harness([session({ id: "a" }), session({ id: "b" })]);
    expect(sessionActions(h.ctx).menuFor(["a", "b"]).map((m) => m.id)).toEqual(["batchStop", "batchArchive", "batchDelete"]);
  });

  test("project row offers new session and remove", () => {
    const h = harness([]);
    const ids = sessionActions(h.ctx).menuFor(["project:p1"]).map((m) => m.id);
    expect(ids).toEqual(["newSession", "newFolder", "pickFolder", "removeProject"]);
  });
});

describe("run", () => {
  test("a session key with nothing selected shows a notice and calls nothing", async () => {
    const h = harness([]);
    const r = await sessionActions(h.ctx).run("stop", []);
    expect(r.ok).toBe(false);
    expect(h.notices).toEqual(["Select a session first."]);
    expect(h.calls).toEqual([]);
  });

  test("stop on an external session confirms; declining makes no call", async () => {
    const h = harness([session({ id: "a", external: true })], { "session.stop": () => ({ ok: true, removed: false }) });
    h.answer.ok = false;
    const r = await sessionActions(h.ctx).run("stop", ["a"]);
    expect(r.ok).toBe(false);
    expect(h.confirms.length).toBe(1);
    expect(h.calls).toEqual([]);
  });

  test("stop calls the route", async () => {
    const h = harness([session({ id: "a", live: true })], { "session.stop": () => ({ ok: true, removed: false }) });
    const r = await sessionActions(h.ctx).run("stop", ["a"]);
    expect(r.ok).toBe(true);
    expect(h.calls).toEqual([{ name: "session.stop", input: { sessionId: "a" } }]);
  });

  test("restart of an external session is refused", async () => {
    const h = harness([session({ id: "a", external: true })]);
    const r = await sessionActions(h.ctx).run("restart", ["a"]);
    expect(r.message).toBe("This session is open in another terminal");
    expect(h.calls).toEqual([]);
  });

  test("restart opens the session and returns the launch", async () => {
    const launch = { ok: true, sessionId: "a", launchId: "l", cwd: "C:/p1", launcher: { kind: "claude", args: {} } };
    const h = harness([session({ id: "a", live: true })], { "session.restart": () => launch });
    const r = await sessionActions(h.ctx).run("restart", ["a"]);
    expect(r.ok).toBe(true);
    expect(r.prepared?.launchId).toBe("l");
    expect(h.opened).toEqual([{ kind: "session", id: "a" }]);
  });

  test("a missing folder shows in the error bar", async () => {
    const h = harness([session({ id: "a" })], { prepare: () => ({ ok: false, error: "cwdMissing", cwd: "C:/gone" }) });
    const r = await sessionActions(h.ctx).run("start", ["a"]);
    expect(r.ok).toBe(false);
    expect(h.errors).toContain("Folder no longer exists: C:/gone");
  });

  test("take over of a busy session confirms first, a failure reads the spec text", async () => {
    const h = harness([session({ id: "a", external: true, status: "running" })], { "session.takeover": () => ({ ok: false }) });
    const r = await sessionActions(h.ctx).run("takeover", ["a"]);
    expect(h.confirms[0]?.message).toContain("This session is running in the other terminal");
    expect(r.ok).toBe(false);
    expect(h.errors).toContain("The other Claude process did not end. Close it and try again.");
  });

  test("archive refuses a working session", async () => {
    const h = harness([session({ id: "a", live: true, status: "running" })]);
    const r = await sessionActions(h.ctx).run("archive", ["a"]);
    expect(r.message).toBe("It is still working. Stop it (x) or wait until it finishes to archive it.");
    expect(h.calls).toEqual([]);
  });

  test("archive and unarchive send the session state", async () => {
    const h = harness([session({ id: "a", pinned: "top" })], { "sessionState.patch": () => ({ ok: true }) });
    const r = await sessionActions(h.ctx).run("archive", ["a"]);
    expect(r.message).toBe("Archived");
    expect(h.calls[0]).toEqual({ name: "sessionState.patch", input: { id: "a", pinned: "top", name: null, archived: true } });
  });

  test("archive stops an idle live session first", async () => {
    const h = harness([session({ id: "a", live: true, status: "idle" })], {
      "session.stop": () => ({ ok: true, removed: false }),
      "sessionState.patch": () => ({ ok: true }),
    });
    await sessionActions(h.ctx).run("archive", ["a"]);
    expect(h.calls.map((c) => c.name)).toEqual(["session.stop", "sessionState.patch"]);
  });

  test("pin cycles and refuses a session with no transcript", async () => {
    const h = harness([session({ id: "a", pinned: "top" }), session({ id: "n", title: null, firstPrompt: null })], { "sessionState.patch": () => ({ ok: true }) });
    await sessionActions(h.ctx).run("pin", ["a"]);
    expect((h.calls[0]?.input as { pinned: string }).pinned).toBe("bottom");
    const r = await sessionActions(h.ctx).run("pin", ["n"]);
    expect(r.message).toBe("Send something first: a new session has nothing to pin yet.");
  });

  test("delete maps the server skip reasons and the success text", async () => {
    const h = harness([session({ id: "a" }), session({ id: "b" })], {
      "session.delete": (i) => ((i as { id: string }).id === "a" ? { deleted: ["a"], skipped: [] } : { deleted: [], skipped: [{ id: "b", error: "nothing" }] }),
    });
    const ok = await sessionActions(h.ctx).run("delete", ["a"]);
    expect(ok.message).toBe("Moved to the trash · Shift+Z to see the trash");
    const bad = await sessionActions(h.ctx).run("delete", ["b"]);
    expect(bad.message).toBe("Nothing to delete: the transcript is gone.");
  });

  test("delete of a live session says stop it first without a call", async () => {
    const h = harness([session({ id: "a", live: true })]);
    const r = await sessionActions(h.ctx).run("delete", ["a"]);
    expect(r.message).toBe("Stop it first");
    expect(h.calls).toEqual([]);
  });

  test("rename saves the trimmed name, empty clears it, cancel does nothing", async () => {
    const h = harness([session({ id: "a", name: "old" })], { "sessionState.patch": () => ({ ok: true }) });
    let answer: string | null = "  new  ";
    const act = sessionActions(h.ctx, { promptText: async () => answer });
    await act.run("rename", ["a"]);
    expect((h.calls[0]?.input as { name: string | null }).name).toBe("new");
    answer = "";
    await act.run("rename", ["a"]);
    expect((h.calls[1]?.input as { name: string | null }).name).toBeNull();
    answer = null;
    await act.run("rename", ["a"]);
    expect(h.calls.length).toBe(2);
  });

  test("copy response copies the last text and reports its length", async () => {
    const copied: string[] = [];
    const h = harness([session({ id: "a" })], { lastResponse: () => ({ text: "hello" }) });
    const r = await sessionActions(h.ctx, { clipboard: (t) => void copied.push(t) }).run("copyResponse", ["a"]);
    expect(copied).toEqual(["hello"]);
    expect(r.message).toBe("Copied the last response (5 characters)");
  });

  test("new session asks for the soft cap and declining is silent", async () => {
    const launch = { ok: true, sessionId: "n", launchId: "l", cwd: "C:/p1", launcher: { kind: "claude", args: {} }, warn: { live: 5, cap: 5 } };
    const h = harness([], {
      "projects.list": () => ({ projects: [{ key: "p1", path: "C:/p1", name: "p1", position: 0 }] }),
      "accounts.list": () => ({ accounts: [], active: "default" }),
      prepare: () => launch,
    });
    h.answer.ok = false;
    const r = await sessionActions(h.ctx).run("newSession", ["project:p1"]);
    expect(r.ok).toBe(false);
    expect(h.confirms[0]?.message).toBe("5 sessions are live (soft limit 5). Start another anyway?");
    expect(h.opened).toEqual([]);
    h.answer.ok = true;
    const ok = await sessionActions(h.ctx).run("newSession", ["project:p1"]);
    expect(ok.ok).toBe(true);
    expect(h.patches).toEqual([
      { op: "newSession", project: "p1", id: "n" },
      { op: "collapse", key: "project:p1", collapsed: false },
    ]);
    expect(h.opened).toEqual([{ kind: "session", id: "n" }]);
  });
});
