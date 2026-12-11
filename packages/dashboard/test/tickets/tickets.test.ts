import { describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import {
  applyAutoMove,
  boardKeys,
  createTicketStore,
  jiraDrift,
  linkTickets,
  moveTicket,
  podId,
  podKey,
  podsStage,
  prStage,
  ticketFields,
  TICKET_LIMITS,
  type LinkPod,
  type Ticket,
  type TicketBoard,
  type TicketLink,
} from "../../src/ext/g10";
import type { TrackedPr } from "../../src/ext/g8";
import { dashboardMigrations } from "../../src/ext/g3";

const PATTERN = "[A-Z][A-Z0-9]+-\\d+";

const pr = (over: Partial<TrackedPr> = {}): TrackedPr => ({
  owner: "o",
  repo: "r",
  number: 1,
  title: "ABC-1 change",
  url: "u",
  state: "open",
  draft: false,
  branch: "feature/abc-1-x",
  labels: [],
  reviewDecision: null,
  changesRequested: false,
  checks: { state: "passed", passed: 3, total: 3, details: [] },
  ready: false,
  rc: false,
  scope: "mine",
  ...over,
});
const pod = (name: string, healthy = true): LinkPod => ({ context: "c", namespace: "n", name, healthy });
const ticket = (id: string, key: string, status = "Open", over: Partial<Ticket> = {}): Ticket => ({
  id,
  key,
  description: "",
  status,
  autoMove: null,
  podLinks: [],
  aliases: [],
  order: 0,
  ...over,
});
const board = (tickets: Ticket[], over: Partial<TicketBoard> = {}): TicketBoard => ({
  tickets: tickets.map((t, i) => ({ ...t, order: i })),
  autoMoveMemory: {},
  ignored: [],
  ...over,
});
const link = (prs: TrackedPr[]): TicketLink => ({ prs, autoPods: [], manualPods: [], branches: [], stages: { branch: "none", pr: "none", pods: "none" } });

describe("stages and pod ids", () => {
  test("pr stage", () => {
    expect(prStage([])).toBe("none");
    expect(prStage([pr()])).toBe("ok");
    expect(prStage([pr({ draft: true })])).toBe("pending");
    expect(prStage([pr({ reviewDecision: "REVIEW_REQUIRED" })])).toBe("pending");
    expect(prStage([pr({ changesRequested: true })])).toBe("fail");
    expect(prStage([pr({ checks: { state: "failed", passed: 1, total: 3, details: [] } })])).toBe("fail");
    expect(prStage([pr({ state: "merged" })])).toBe("ok");
    expect(prStage([pr({ state: "closed" })])).toBe("warn");
  });
  test("pods stage", () => {
    expect(podsStage([])).toBe("none");
    expect(podsStage([pod("a")])).toBe("ok");
    expect(podsStage([pod("a", false)])).toBe("fail");
    expect(podsStage([pod("a"), pod("b", false)])).toBe("warn");
  });
  test("workload name drops the generated tail", () => {
    expect(podId(pod("api-7f9c8d6b5-x2k4j"))).toBe("c/n/api");
    expect(podId(pod("db-0"))).toBe("c/n/db");
    expect(podId(pod("api"))).toBe("c/n/api");
  });
  test("pod key anywhere in the name", () => {
    expect(podKey("abc-1-x", PATTERN)).toBe("ABC-1");
    expect(podKey("svc-abc-1", PATTERN)).toBe("ABC-1");
    expect(podKey("svc-api", PATTERN)).toBe("");
  });
});

describe("linkTickets", () => {
  test("links by key and alias, deduped, and reports unlinked", () => {
    const b = board([ticket("t1", "ABC-1", "Open", { aliases: ["qq-5"] })]);
    const { links, unlinked, unlinkedKeys } = linkTickets(
      b,
      [pr(), pr({ number: 2, title: "other", branch: "xyz-9-y", scope: "mine" }), pr({ number: 3, title: "qq-5 x", branch: "b" })],
      [pod("abc-1-api-7f"), pod("xyz-9-api")],
      PATTERN,
    );
    const l = links.t1!;
    expect(l.prs.map((p) => p.number)).toEqual([1]);
    expect(l.branches).toEqual(["feature/abc-1-x"]);
    expect(l.autoPods).toHaveLength(1);
    expect(l.stages).toEqual({ branch: "ok", pr: "ok", pods: "ok" });
    expect(unlinked.map((u) => u.key)).toEqual(["XYZ-9"]);
    expect(unlinkedKeys).toEqual(["XYZ-9"]);
  });
  test("PR key from the title as given, else the upper-cased branch; invalid pattern falls back", () => {
    const b = board([ticket("t1", "ABC-1")]);
    expect(linkTickets(b, [pr({ title: "abc-1 lower", branch: "none" })], [], PATTERN).links.t1!.prs).toHaveLength(0);
    expect(linkTickets(b, [pr({ title: "none", branch: "feature/abc-1" })], [], PATTERN).links.t1!.prs).toHaveLength(1);
    expect(linkTickets(b, [pr()], [], "(").links.t1!.prs).toHaveLength(1);
  });
  test("links a pod by hand and excludes it from unlinked", () => {
    const p = pod("api-overwrite");
    const b = board([ticket("t3", "ABC-3", "Open", { podLinks: ["c/n/api-overwrite"] })]);
    const { links, unlinked } = linkTickets(b, [], [p, pod("abc-4-api"), pod("abc-3-x")], PATTERN);
    expect(links.t3!.manualPods).toEqual([p]);
    expect(links.t3!.autoPods.map((x) => x.name)).toEqual(["abc-3-x"]);
    expect(unlinked.map((u) => u.key)).toEqual(["ABC-4"]);
    const hand = board([ticket("t3", "ABC-3", "Open", { podLinks: ["c/n/abc-9-api"] })]);
    expect(linkTickets(hand, [], [pod("abc-9-api-7f9c8d6b5-x2k4j")], PATTERN).unlinked[0]?.pods ?? []).toEqual([]);
  });
  test("ignored and review-only keys are hidden but stay in unlinkedKeys", () => {
    const b = board([], { ignored: ["xyz-9"] });
    const prs = [pr({ title: "XYZ-9 a" }), pr({ number: 2, title: "REV-1 b", scope: "review" }), pr({ number: 3, title: "OTH-2 c", scope: "mine" })];
    const r = linkTickets(b, prs, [], PATTERN);
    expect(r.unlinked.map((u) => u.key)).toEqual(["OTH-2"]);
    expect(r.unlinkedKeys.sort()).toEqual(["OTH-2", "REV-1", "XYZ-9"]);
    const withPods = linkTickets(board([]), [pr({ title: "REV-1 b", scope: "review" })], [pod("rev-1-api")], PATTERN);
    expect(withPods.unlinked.map((u) => u.key)).toEqual(["REV-1"]);
  });
});

describe("applyAutoMove", () => {
  const columns = ["Open", "In Review", "Ready", "Done"];
  const targets = { openPr: "In Review", readyToMerge: "ready", merged: "Done" };
  const opts = { columns, targets, readyLabel: ["ready to merge"], autoMove: true, now: 100 };

  test("moves right, right-most rule, placed last, once", () => {
    const b = board([ticket("a", "A-1"), ticket("z", "Z-1", "Ready")]);
    const links = { a: link([pr({ labels: ["Ready to Merge now"] })]) };
    expect(applyAutoMove(b, links, opts)).toBe(true);
    const a = b.tickets.find((t) => t.id === "a")!;
    expect(a.status).toBe("Ready");
    expect(a.movedAt).toBe(100);
    expect(a.autoMovedAt).toBe(100);
    expect(b.tickets.map((t) => t.id)).toEqual(["z", "a"]);
    expect(b.tickets.map((t) => t.order)).toEqual([0, 1]);
    expect(b.autoMoveMemory["A-1"]).toEqual(["openPr", "readyToMerge"]);
    expect(applyAutoMove(b, links, opts)).toBe(false);
  });
  test("a manual move back is not undone until the rule fires anew", () => {
    const b = board([ticket("a", "A-1")]);
    const links = { a: link([pr()]) };
    applyAutoMove(b, links, opts);
    moveTicket(b, "a", "Open", 0, 200);
    expect(applyAutoMove(b, links, opts)).toBe(false);
    expect(b.tickets[0]!.status).toBe("Open");
    applyAutoMove(b, { a: link([]) }, opts);
    expect(b.autoMoveMemory["A-1"]).toBeUndefined();
    applyAutoMove(b, links, opts);
    expect(b.tickets[0]!.status).toBe("In Review");
  });
  test("never moves left, from an unknown column, when off or to an unknown target; memory still updated", () => {
    const links = (id: string) => ({ [id]: link([pr()]) });
    const done = board([ticket("a", "A-1", "Done")]);
    expect(applyAutoMove(done, links("a"), opts)).toBe(true);
    expect(done.tickets[0]!.status).toBe("Done");
    expect(done.autoMoveMemory["A-1"]).toEqual(["openPr"]);
    const gone = board([ticket("a", "A-1", "Gone")]);
    applyAutoMove(gone, links("a"), opts);
    expect(gone.tickets[0]!.status).toBe("Gone");
    const off = board([ticket("a", "A-1", "Open", { autoMove: false })]);
    applyAutoMove(off, links("a"), opts);
    expect(off.tickets[0]!.status).toBe("Open");
    const dflt = board([ticket("a", "A-1")]);
    applyAutoMove(dflt, links("a"), { ...opts, autoMove: false });
    expect(dflt.tickets[0]!.status).toBe("Open");
    const own = board([ticket("a", "A-1", "Open", { autoMove: true })]);
    applyAutoMove(own, links("a"), { ...opts, autoMove: false });
    expect(own.tickets[0]!.status).toBe("In Review");
    const noTarget = board([ticket("a", "A-1")]);
    applyAutoMove(noTarget, links("a"), { ...opts, targets: { ...targets, openPr: "" } });
    expect(noTarget.tickets[0]!.status).toBe("Open");
  });
  test("a ticket without link data keeps its memory; merged and closed rules", () => {
    const b = board([ticket("a", "A-1"), ticket("m", "M-1", "In Review"), ticket("c", "C-1")], { autoMoveMemory: { "A-1": ["openPr"] } });
    const links = { m: link([pr({ state: "merged" })]), c: link([pr({ state: "closed" })]) };
    applyAutoMove(b, links, opts);
    expect(b.autoMoveMemory["A-1"]).toEqual(["openPr"]);
    expect(b.tickets.find((t) => t.id === "m")!.status).toBe("Done");
    expect(b.tickets.find((t) => t.id === "c")!.status).toBe("Open");
    expect(b.autoMoveMemory["C-1"]).toBeUndefined();
  });
  test("ready rule is off while readyLabel is empty; a draft fires nothing", () => {
    const b = board([ticket("a", "A-1")]);
    applyAutoMove(b, { a: link([pr({ labels: ["ready to merge"], draft: true })]) }, { ...opts, readyLabel: [] });
    expect(b.tickets[0]!.status).toBe("Open");
    const c = board([ticket("a", "A-1")]);
    applyAutoMove(c, { a: link([pr({ labels: ["ready to merge"] })]) }, { ...opts, readyLabel: [] });
    expect(c.autoMoveMemory["A-1"]).toEqual(["openPr"]);
  });
});

describe("moveTicket", () => {
  const build = () => board([ticket("a", "A-1"), ticket("b", "A-2"), ticket("c", "A-3", "Done")]);
  test("inserts at an index in another column and renumbers", () => {
    const b = build();
    moveTicket(b, "c", "Open", 1, 5);
    expect(b.tickets.map((t) => t.id)).toEqual(["a", "c", "b"]);
    expect(b.tickets.map((t) => t.order)).toEqual([0, 1, 2]);
    expect(b.tickets[1]!.movedAt).toBe(5);
  });
  test("reorders within a column without movedAt", () => {
    const b = build();
    moveTicket(b, "a", "Open", 1, 5);
    expect(b.tickets.map((t) => t.id)).toEqual(["b", "a", "c"]);
    expect(b.tickets[1]!.movedAt).toBeUndefined();
  });
  test("Infinity appends to the column; unknown id does nothing", () => {
    const b = build();
    moveTicket(b, "a", "Open", Infinity, 5);
    expect(b.tickets.map((t) => t.id)).toEqual(["b", "a", "c"]);
    moveTicket(b, "zz", "Open", 0, 5);
    expect(b.tickets).toHaveLength(3);
  });
});

describe("jiraDrift", () => {
  const columns = ["Open", "In Progress", "In Review", "Done"];
  const map = { draft: "Open", "in progress": "In Progress", "in review": "In Review" };
  test("ahead and behind", () => {
    expect(jiraDrift(ticket("a", "X-1", "Open"), "In Review", columns, map)).toEqual({ expected: "In Review", direction: "ahead", muted: false });
    expect(jiraDrift(ticket("a", "X-1", "Done"), "in progress", columns, map)).toEqual({ expected: "In Progress", direction: "behind", muted: false });
  });
  test("none when equal, unmapped, missing, map empty or column missing", () => {
    expect(jiraDrift(ticket("a", "X-1", "In Review"), "In Review", columns, map)).toBeUndefined();
    expect(jiraDrift(ticket("a", "X-1"), "Weird", columns, map)).toBeUndefined();
    expect(jiraDrift(ticket("a", "X-1"), undefined, columns, map)).toBeUndefined();
    expect(jiraDrift(ticket("a", "X-1"), "In Review", columns, {})).toBeUndefined();
    expect(jiraDrift(ticket("a", "X-1"), "In Review", ["Open", "Done"], map)).toBeUndefined();
  });
  test("muted while jiraMuted equals the status; board spelling is returned", () => {
    expect(jiraDrift(ticket("a", "X-1", "Open", { jiraMuted: "In Review" }), "In Review", columns, map)?.muted).toBe(true);
    expect(jiraDrift(ticket("a", "X-1", "Open", { jiraMuted: "Draft" }), "In Review", columns, map)?.muted).toBe(false);
    expect(jiraDrift(ticket("a", "X-1", "Open"), "In Review", ["Open", "IN REVIEW"], map)?.expected).toBe("IN REVIEW");
  });
});

describe("store", () => {
  const open = () => {
    const db = openDb(":memory:");
    for (const m of dashboardMigrations()) m.up(db);
    return db;
  };

  test("round trip", () => {
    const db = open();
    const store = createTicketStore(db);
    store.update((b) => {
      b.tickets.push(ticket("11111111-1111-1111-1111-111111111111", "ABC-1", "Open", { description: "d", aliases: ["XY-2"], podLinks: ["c/n/api-7f9c8d6b5-x2k4j"], reference: "163", jiraMuted: "Done", movedAt: 5 }));
      b.autoMoveMemory["ABC-1"] = ["openPr", "merged"];
      b.ignored.push("QQ-1");
    });
    const b = store.read();
    expect(b.tickets).toHaveLength(1);
    expect(b.tickets[0]).toMatchObject({ key: "ABC-1", description: "d", aliases: ["XY-2"], podLinks: ["c/n/api"], reference: "163", jiraMuted: "Done", movedAt: 5, autoMove: null });
    expect(b.autoMoveMemory).toEqual({ "ABC-1": ["openPr", "merged"] });
    expect(b.ignored).toEqual(["QQ-1"]);
    expect(db.get<{ id: string }>("SELECT id FROM ticket WHERE kind = 'memory'")?.id).toBe("memory:ABC-1");
    expect(db.get<{ id: string }>("SELECT id FROM ticket WHERE kind = 'ignored'")?.id).toBe("ignored:QQ-1");
  });
  test("only changed rows are written and removed rows are deleted", () => {
    const db = open();
    const store = createTicketStore(db);
    store.update((b) => b.tickets.push(ticket("a", "A-1"), ticket("b", "B-1", "Open", { order: 1 })));
    db.run("UPDATE ticket SET body = body || ' ' WHERE id = 'b'");
    const before = db.get<{ body: string }>("SELECT body FROM ticket WHERE id = 'b'")!.body;
    store.update((b) => {
      b.tickets[0]!.description = "changed";
    });
    expect(db.get<{ body: string }>("SELECT body FROM ticket WHERE id = 'b'")!.body).toBe(before);
    store.update((b) => {
      b.tickets.splice(0, 1);
    });
    expect(store.read().tickets.map((t) => t.id)).toEqual(["b"]);
  });
  test("invalid rows are dropped on read and never overwritten or deleted", () => {
    const db = open();
    const store = createTicketStore(db);
    db.run("INSERT INTO ticket (id, kind, key, position, body) VALUES ('bad', 'ticket', 'BAD-1', 0, 'not json')");
    db.run("INSERT INTO ticket (id, kind, key, position, body) VALUES ('memory:X-1', 'memory', 'X-1', 0, '{}')");
    store.update((b) => {
      b.tickets.push(ticket("a", "A-1"));
    });
    expect(store.read().tickets.map((t) => t.id)).toEqual(["a"]);
    expect(store.read().autoMoveMemory).toEqual({});
    store.update((b) => {
      b.tickets.length = 0;
    });
    expect(db.all("SELECT id FROM ticket ORDER BY id").map((r) => (r as { id: string }).id)).toEqual(["bad", "memory:X-1"]);
  });
  test("limits are applied on read", () => {
    const db = open();
    db.run("INSERT INTO ticket (id, kind, key, position, body) VALUES ('a', 'ticket', 'A-1', 0, ?)", [JSON.stringify({ status: "Open", description: "x".repeat(6000), aliases: Array.from({ length: 80 }, (_, i) => `K-${i}`) })]);
    const t = createTicketStore(db).read().tickets[0]!;
    expect(t.description).toHaveLength(TICKET_LIMITS.description);
    expect(t.aliases).toHaveLength(TICKET_LIMITS.aliases);
  });
  test("a throw rolls back", () => {
    const db = open();
    const store = createTicketStore(db);
    expect(() =>
      store.update((b) => {
        b.tickets.push(ticket("a", "A-1"));
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(store.read().tickets).toEqual([]);
    expect(db.all("SELECT id FROM ticket")).toEqual([]);
  });
  test("boardKeys: keys and aliases upper-cased, undefined without the table", () => {
    const db = open();
    createTicketStore(db).update((b) => {
      b.tickets.push(ticket("a", "abc-1", "Open", { aliases: ["xy-2"] }));
    });
    expect([...boardKeys(db)!].sort()).toEqual(["ABC-1", "XY-2"]);
    expect(boardKeys(openDb(":memory:"))).toBeUndefined();
  });
});

test("ticketFields", () => {
  expect(ticketFields().map((f) => f.key)).toEqual(["layout", "ticketPattern", "autoMove", "readyLabel", "notesFolder", "notify"]);
});
