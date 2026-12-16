import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesHolder } from "@kedalion/files";
import { createFilesRoots, createFilesService, type FilesService } from "@kedalion/files/files-service";
import { defaultWriteDeps, writeHolder } from "@kedalion/files/write";
import { dashboardMigrations } from "../../src/ext/g3";
import { createTicketStore } from "../../src/ext/g10";
import { registerTicketsRoot, ticketActions } from "../../src/ext/g12";
import { resetJiraCaches } from "../../src/ext/g9";
import { createTestSourceCtx, testConnection, type TestSourceCtx } from "../../src/testing";
import type { DashboardRuntime } from "../../src/types";

let base: string;
let proj: string;
let tickets: string;
let service: FilesService;
let roots: ReturnType<typeof createFilesRoots>;
let registered: { path: string; id?: string }[];

const actions = ticketActions();
type Opts = Parameters<typeof createTestSourceCtx>[0];

function makeCtx(o: Opts = {}): TestSourceCtx {
  const ctx = createTestSourceCtx({
    ticketsRoot: tickets,
    projects: [{ id: "p1", path: proj }],
    migrate: (db) => dashboardMigrations()[0]!.up(db),
    ...o,
  });
  ctx.mctx.fill({
    registerRoot: (path: string, id?: string) => {
      registered.push({ path, id });
      roots.register(path, id);
    },
  });
  return ctx;
}

const run = (name: string, ctx: TestSourceCtx, payload: unknown, config: Record<string, unknown> = {}): Promise<any> =>
  Promise.resolve().then(() => actions[name]!(payload, config, ctx));
const fail = async (p: Promise<unknown>): Promise<{ code?: string; message: string }> => {
  try {
    await p;
  } catch (e) {
    return e as { code?: string; message: string };
  }
  throw new Error("did not throw");
};

const board = (ctx: TestSourceCtx) => createTicketStore(ctx.db).read();
const addTicket = (ctx: TestSourceCtx, key = "ABC-1", config: Record<string, unknown> = {}) => run("add", ctx, { key }, config);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "kd-tickets-"));
  proj = join(base, "proj");
  tickets = join(base, "tickets");
  mkdirSync(proj);
  registered = [];
  roots = createFilesRoots();
  roots.setProjects([{ id: "p1", path: proj }]);
  service = createFilesService({ roots, publish: () => {} }).service;
  filesHolder.set(service);
  writeHolder.set(defaultWriteDeps(service.fs, { takeSaveTarget: () => false }));
  resetJiraCaches();
});
afterEach(() => {
  service.stop();
  rmSync(base, { recursive: true, force: true });
});

describe("board actions", () => {
  test("add: key at the start, upper-cased, first column, autoMove from config", async () => {
    const ctx = makeCtx();
    const t = await run("add", ctx, { key: "  abc-12 fix the thing", description: "d" }, { autoMove: false });
    expect(t).toMatchObject({ key: "ABC-12", status: "Open", description: "d", autoMove: false, order: 0 });
    expect(board(ctx).tickets).toHaveLength(1);
    const second = await addTicket(ctx, "ABC-13");
    expect(second).toMatchObject({ order: 1, autoMove: true });
  });

  test("add: error texts", async () => {
    const ctx = makeCtx();
    expect((await fail(run("add", ctx, { key: "nothing" }))).message).toBe("Not a ticket key.");
    await addTicket(ctx);
    expect((await fail(addTicket(ctx))).message).toBe("The ticket is already on the board.");
    ctx.db.transaction(() => {
      for (let i = 0; i < 299; i++) {
        ctx.db.run("INSERT INTO ticket (id, kind, key, position, body) VALUES (?, 'ticket', ?, ?, ?)", [`i${i}`, `Z-${i}`, i + 1, JSON.stringify({ status: "Open" })]);
      }
    });
    expect((await fail(addTicket(ctx, "ABC-2"))).message).toBe("The board is full.");
  });

  test("add uses the pattern of the config", async () => {
    const ctx = makeCtx();
    expect((await run("add", ctx, { key: "T7 go" }, { ticketPattern: "T\\d+" })).key).toBe("T7");
  });

  test("add: reference typed keeps its digits; only with referencePattern", async () => {
    const plain = makeCtx();
    expect((await run("add", plain, { key: "ABC-1", reference: "99" })).reference).toBeUndefined();
    const ctx = makeCtx({ settings: { tickets: { ...makeCtx().settings().tickets, referencePattern: "PCR#(\\d+)" } } });
    expect((await run("add", ctx, { key: "ABC-1", reference: "PCR#163" })).reference).toBe("163");
  });

  test("add: reference found on Jira, a Jira failure is ignored", async () => {
    const tickets_ = { ...makeCtx().settings().tickets, referencePattern: "PCR\\s*#\\s*(\\d+)" };
    const issue = { key: "ABC-1", fields: { summary: "s", parent: { fields: { summary: "Parent" } }, labels: [], issuelinks: [{ outwardIssue: { fields: { summary: "see PCR #77" } } }] } };
    const ok = makeCtx({
      settings: { tickets: tickets_ },
      connections: { jira: testConnection("jira", { id: "ja", baseUrl: "https://jira-a.test" }) },
      fetch: () => new Response(JSON.stringify({ issues: [issue], total: 1 }), { headers: { "content-type": "application/json" } }),
    });
    expect((await addTicket(ok)).reference).toBe("77");
    resetJiraCaches();
    const broken = makeCtx({
      settings: { tickets: tickets_ },
      connections: { jira: testConnection("jira", { id: "jb", baseUrl: "https://jira-b.test" }) },
      fetch: () => {
        throw new Error("down");
      },
    });
    const t = await addTicket(broken);
    expect(t.key).toBe("ABC-1");
    expect(t.reference).toBeUndefined();
  });

  test("move, update, set-auto-move, set-jira-muted", async () => {
    const ctx = makeCtx();
    const a = await addTicket(ctx, "ABC-1");
    const b = await addTicket(ctx, "ABC-2");
    const moved = await run("move", ctx, { id: a.id, status: "Done", index: 0 });
    expect(moved.status).toBe("Done");
    expect(moved.movedAt).toBeDefined();
    expect((await fail(run("move", ctx, { id: a.id, status: "" }))).code).toBe("dashboardInvalid");
    const upd = await run("update", ctx, { id: b.id, description: "new", aliases: ["x-1", "ABC-2", "x-1"] });
    expect(upd).toMatchObject({ description: "new", aliases: ["X-1"] });
    expect((await run("set-auto-move", ctx, { id: b.id, value: false })).autoMove).toBe(false);
    expect((await run("set-auto-move", ctx, { id: b.id, value: null })).autoMove).toBeNull();
    expect((await run("set-jira-muted", ctx, { id: b.id, value: "Done" })).jiraMuted).toBe("Done");
    expect((await run("set-jira-muted", ctx, { id: b.id, value: "" })).jiraMuted).toBeUndefined();
    expect(await run("set-auto-move-all", ctx, { value: false })).toBe(2);
    expect(board(ctx).tickets.every((t) => t.autoMove === false)).toBe(true);
  });

  test("unknown ticket id", async () => {
    const ctx = makeCtx();
    for (const name of ["move", "update", "set-auto-move", "set-jira-muted", "link-key", "link-pod", "notes-get", "notes-set", "remove"]) {
      const e = await fail(run(name, ctx, { id: "nope", key: "ABC-9", pod: "c/ns/w", status: "Done", kind: "sql" }));
      expect(e.code).toBe("dashboardNotFound");
      expect(e.message).toBe("The ticket was not found.");
    }
    expect((await fail(run("file-get", ctx, { id: "nope", kind: "sql" }))).message).toBe("The ticket was not found.");
  });

  test("ignore, unignore and key errors", async () => {
    const ctx = makeCtx();
    await run("ignore", ctx, { key: "abc-5 title" });
    await run("ignore", ctx, { key: "ABC-5" });
    expect(board(ctx).ignored).toEqual(["ABC-5"]);
    expect((await fail(run("ignore", ctx, { key: "zzz" }))).message).toBe("Not a ticket key.");
    await run("unignore", ctx, { key: "abc-5" });
    expect(board(ctx).ignored).toEqual([]);
  });

  test("link-key and link-pod", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    expect((await run("link-key", ctx, { id: t.id, key: "def-4" })).aliases).toEqual(["DEF-4"]);
    expect((await run("link-key", ctx, { id: t.id, key: "def-4" })).aliases).toEqual(["DEF-4"]);
    expect((await run("link-key", ctx, { id: t.id, key: "abc-1" })).aliases).toEqual(["DEF-4"]);
    expect((await fail(run("link-key", ctx, { id: t.id, key: "bad key" }))).message).toBe("Not a ticket key.");
    expect((await addTicket(ctx, "ABC-2").then(() => fail(addTicket(ctx, "def-4")))).message).toBe("The ticket is already on the board.");
    const linked = await run("link-pod", ctx, { id: t.id, pod: "c/ns/api-5d8f9c7b6d-x7k2p", linked: true });
    expect(linked.podLinks).toEqual(["c/ns/api"]);
    expect((await run("link-pod", ctx, { id: t.id, pod: "c/ns/api", linked: false })).podLinks).toEqual([]);
    expect((await fail(run("link-pod", ctx, { id: t.id, pod: "" }))).message).toBe("Not a pod.");
  });

  test("pr and rc are the GitHub actions", () => {
    expect(typeof actions.pr).toBe("function");
    expect(typeof actions.rc).toBe("function");
  });

  test("every action of the spec exists", () => {
    const names = [
      "add", "move", "update", "remove", "remove-many", "ignore", "unignore", "link-key", "link-pod", "set-auto-move", "set-auto-move-all", "set-jira-muted",
      "pr", "rc", "notes-get", "notes-set", "file-get", "file-set", "templates-get", "templates-set",
    ];
    expect(Object.keys(actions).sort()).toEqual(names.sort());
  });
});

describe("notes", () => {
  test("get: no file shows the stored notes; set writes the file under the tickets root and clears them", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    createTicketStore(ctx.db).update((b) => void (b.tickets[0]!.notes = "old notes"));
    const before = await run("notes-get", ctx, { id: t.id });
    expect(before).toMatchObject({ text: "old notes", exists: false, project: "kedalion-tickets", path: "ABC-1.md" });

    const saved = await run("notes-set", ctx, { id: t.id, text: "# hi" });
    expect(saved).toMatchObject({ text: "# hi", exists: true, project: "kedalion-tickets", path: "ABC-1.md" });
    expect(saved.etag).toBeTruthy();
    expect(saved.hash).toBeTruthy();
    expect(readFileSync(join(tickets, "ABC-1.md"), "utf8")).toBe("# hi");
    expect(board(ctx).tickets[0]!.notes).toBeUndefined();
    expect(registered).toEqual([{ path: tickets, id: "kedalion-tickets" }]);

    const got = await run("notes-get", ctx, { id: t.id });
    expect(got).toMatchObject({ text: "# hi", exists: true, etag: saved.etag, hash: saved.hash });
    await run("notes-set", ctx, { id: t.id, text: "again", expected: { etag: saved.etag, hash: saved.hash } });
    expect(registered).toHaveLength(1);
  });

  test("conflict passes through as fileChanged", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    const saved = await run("notes-set", ctx, { id: t.id, text: "one" });
    writeFileSync(join(tickets, "ABC-1.md"), "changed outside!");
    const e = await fail(run("notes-set", ctx, { id: t.id, text: "two", expected: { etag: saved.etag, hash: saved.hash } }));
    expect(e.code).toBe("fileChanged");
    expect(readFileSync(join(tickets, "ABC-1.md"), "utf8")).toBe("changed outside!");
  });

  test("notes folder inside an Explorer project; outside one it is refused", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    mkdirSync(join(proj, "notes"));
    const saved = await run("notes-set", ctx, { id: t.id, text: "in project" }, { notesFolder: join(proj, "notes") });
    expect(saved).toMatchObject({ project: "p1", path: "notes/ABC-1.md", exists: true });
    expect(readFileSync(join(proj, "notes", "ABC-1.md"), "utf8")).toBe("in project");
    expect(existsSync(tickets)).toBe(false);

    const outside = join(base, "elsewhere");
    mkdirSync(outside);
    const e = await fail(run("notes-get", ctx, { id: t.id }, { notesFolder: outside }));
    expect(e.message).toBe("The notes folder is not inside an Explorer project.");
    expect(e.code).toBe("dashboardInvalid");
  });

  test("a notes file linking outside the projects", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    const secret = join(base, "secret.md");
    writeFileSync(secret, "secret");
    mkdirSync(tickets);
    try {
      symlinkSync(secret, join(tickets, "ABC-1.md"));
    } catch {
      return;
    }
    expect((await fail(run("notes-get", ctx, { id: t.id }))).message).toBe("The notes file links outside the Explorer projects.");
    expect((await fail(run("notes-set", ctx, { id: t.id, text: "x" }))).message).toBe("The notes file links outside the Explorer projects.");
    expect(readFileSync(secret, "utf8")).toBe("secret");
  });

  test("remove writes the stored notes to the file first", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    createTicketStore(ctx.db).update((b) => {
      b.tickets[0]!.notes = "keep me";
      b.autoMoveMemory["ABC-1"] = ["openPr"];
    });
    expect(await run("remove", ctx, { id: t.id })).toBeNull();
    expect(readFileSync(join(tickets, "ABC-1.md"), "utf8")).toBe("keep me");
    expect(board(ctx)).toMatchObject({ tickets: [], autoMoveMemory: {} });
  });

  test("remove does not overwrite an existing notes file", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    await run("notes-set", ctx, { id: t.id, text: "file text" });
    createTicketStore(ctx.db).update((b) => void (b.tickets[0]!.notes = "stale"));
    await run("remove", ctx, { id: t.id });
    expect(readFileSync(join(tickets, "ABC-1.md"), "utf8")).toBe("file text");
  });

  test("a failed notes write keeps the ticket", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    createTicketStore(ctx.db).update((b) => void (b.tickets[0]!.notes = "keep me"));
    mkdirSync(tickets);
    mkdirSync(join(tickets, "ABC-1.md"));
    const e = await fail(run("remove", ctx, { id: t.id }));
    expect(e.code).toBe("dashboardInvalid");
    expect(board(ctx).tickets).toHaveLength(1);
  });
});

describe("query files", () => {
  test("file-get before any write, set creates sql/ and rest/, get returns the tokens", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    expect(await run("file-get", ctx, { id: t.id, kind: "sql" })).toEqual({ text: "", exists: false, project: "kedalion-tickets", path: "sql/ABC-1.sql" });
    expect(existsSync(tickets)).toBe(false);
    const sql = await run("file-set", ctx, { id: t.id, kind: "sql", text: "select 1" });
    expect(sql).toMatchObject({ text: "select 1", exists: true, project: "kedalion-tickets", path: "sql/ABC-1.sql" });
    const rest = await run("file-set", ctx, { id: t.id, kind: "rest", text: "curl x" });
    expect(rest.path).toBe("rest/ABC-1.curl");
    expect(readFileSync(join(tickets, "sql", "ABC-1.sql"), "utf8")).toBe("select 1");
    expect(readFileSync(join(tickets, "rest", "ABC-1.curl"), "utf8")).toBe("curl x");
    const got = await run("file-get", ctx, { id: t.id, kind: "sql" });
    expect(got).toMatchObject({ text: "select 1", exists: true, etag: sql.etag, hash: sql.hash });
  });

  test("kind must be sql or rest; conflict", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    expect((await fail(run("file-get", ctx, { id: t.id, kind: "md" }))).message).toBe("The file kind must be sql or rest.");
    expect((await fail(run("file-set", ctx, { id: t.id, text: "x" }))).message).toBe("The file kind must be sql or rest.");
    const sql = await run("file-set", ctx, { id: t.id, kind: "sql", text: "a" });
    writeFileSync(join(tickets, "sql", "ABC-1.sql"), "b");
    expect((await fail(run("file-set", ctx, { id: t.id, kind: "sql", text: "c", expected: { etag: sql.etag, hash: sql.hash } }))).code).toBe("fileChanged");
  });

  test("no tickets folder", async () => {
    const ctx = makeCtx({ ticketsRoot: "" });
    const t = await addTicket(ctx);
    expect((await fail(run("file-get", ctx, { id: t.id, kind: "sql" }))).message).toBe("There is no tickets folder.");
    const notes = await run("notes-set", ctx, { id: t.id, text: "stored" });
    expect(notes.text).toBe("stored");
    expect(board(ctx).tickets[0]!.notes).toBe("stored");
    expect((await run("notes-get", ctx, { id: t.id })).text).toBe("stored");
  });

  test("a notes folder outside a project is refused for query files too", async () => {
    const ctx = makeCtx();
    const t = await addTicket(ctx);
    const outside = join(base, "elsewhere");
    mkdirSync(outside);
    expect((await fail(run("file-get", ctx, { id: t.id, kind: "rest" }, { notesFolder: outside }))).message).toBe("The notes folder is not inside an Explorer project.");
  });
});

describe("templates", () => {
  test("the example template, set, empty list, limits", async () => {
    const ctx = makeCtx();
    const first = await run("templates-get", ctx, {});
    expect(first.map((t: { id: string }) => t.id)).toEqual(["example"]);
    const set = await run("templates-set", ctx, {
      templates: [{ id: "a", name: " A ", body: "x {{key}}" }, { id: "a", name: "dup", body: "" }, { id: "", name: "no id" }, { id: "b", name: "" }, { id: "c", name: "C" }],
    });
    expect(set).toEqual([{ id: "a", name: "A", body: "x {{key}}" }, { id: "c", name: "C", body: "" }]);
    expect(await run("templates-get", ctx, {})).toEqual(set);
    expect(await run("templates-set", ctx, { templates: [] })).toEqual([]);
    expect(await run("templates-get", ctx, {})).toEqual([]);
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, body: "" }));
    expect(await run("templates-set", ctx, { templates: many })).toHaveLength(50);
  });
});

describe("registerTicketsRoot", () => {
  const rt = (ctx: TestSourceCtx, root: string): DashboardRuntime => ({ mctx: ctx.mctx, ticketsRoot: root }) as unknown as DashboardRuntime;

  test("registers only when the folder exists", async () => {
    const ctx = makeCtx();
    await registerTicketsRoot(rt(ctx, tickets));
    expect(registered).toEqual([]);
    mkdirSync(tickets);
    await registerTicketsRoot(rt(ctx, tickets));
    expect(registered).toEqual([{ path: tickets, id: "kedalion-tickets" }]);
  });

  test("a throw is logged", async () => {
    const ctx = createTestSourceCtx({ ticketsRoot: tickets });
    mkdirSync(tickets);
    ctx.mctx.fill({
      registerRoot: () => {
        throw new Error("files not started");
      },
    });
    await registerTicketsRoot(rt(ctx, tickets));
  });
});
