import { describe, expect, test } from "bun:test";
import {
  type Step,
  agentLinks,
  applyFilters,
  areaOf,
  changeSize,
  entriesOf,
  filesOf,
  filterFiles,
  foldEntries,
  fmtDuration,
  fmtTokens,
  groupRows,
  infoOf,
  kindName,
  lineDiff,
  mcpName,
  noFilters,
  promptsOf,
  statsOf,
  totalsOf,
} from "../../src/trajectory/model";

const user = (label: string, extra: Partial<Step> = {}): Step => ({ kind: "user", label, detail: label, ...extra });
const tool = (name: string, extra: Partial<Step> = {}): Step => ({ kind: "tool", tool: name, label: `${name} call`, detail: name, durationMs: 100, area: "files", ...extra });
const tokens = (o: number) => ({ input: 10, output: o, cacheRead: 5, cacheWrite: 1 });

describe("labels and areas", () => {
  test("mcp names drop prefix and a repeated server word", () => {
    expect(mcpName("mcp__kedalion-data__sql_run")).toBe("sql_run");
    expect(mcpName("mcp__kedalion-browser__browser_click")).toBe("click");
  });

  test("kind column and areas", () => {
    expect(kindName(tool("Agent"))).toBe("→ Agent");
    expect(kindName(user("x", { source: "agent" }))).toBe("← Message");
    expect(kindName(user("x", { source: "task" }))).toBe("← Result");
    expect(areaOf(tool("mcp__kedalion-data__sql_run", { area: "shell" }))).toBe("mcp");
    expect(areaOf(user("x", { source: "task" }))).toBe("agents");
    expect(areaOf(user("x"))).toBe("you");
  });

  test("formats", () => {
    expect(fmtDuration(2500)).toBe("2.5s");
    expect(fmtDuration(125_000)).toBe("2m 5s");
    expect(fmtTokens(1500)).toBe("1.5k");
  });
});

describe("filters, fold and groups", () => {
  const steps: Step[] = [user("fix it"), tool("Read"), tool("Read"), tool("Bash", { area: "shell", error: true }), { kind: "assistant", label: "done", detail: "done" }];

  test("filters by kind, tool, error and query", () => {
    const all = entriesOf(steps);
    expect(applyFilters(all, { ...noFilters(), kinds: ["tool"] })).toHaveLength(3);
    expect(applyFilters(all, { ...noFilters(), tool: "Bash" })).toHaveLength(1);
    expect(applyFilters(all, { ...noFilters(), errorsOnly: true })).toHaveLength(1);
    expect(applyFilters(all, { ...noFilters(), query: "FIX" })).toHaveLength(1);
    expect(applyFilters(all, { ...noFilters(), area: "shell" })).toHaveLength(1);
  });

  test("folds finished calls of one area", () => {
    const folded = foldEntries(entriesOf(steps));
    expect(folded).toHaveLength(4);
    const f = folded.find((e) => e.fold);
    expect(f?.fold?.members).toEqual([1, 2]);
    expect(f?.fold?.ms).toBe(200);
  });

  test("groups runs of 3 or more thinking and shell steps", () => {
    const run: Step[] = [
      { kind: "thinking", label: "t", detail: "t", durationMs: 10 },
      tool("Bash", { area: "shell", durationMs: 50 }),
      { kind: "thinking", label: "t", detail: "t", durationMs: 10 },
      user("p"),
      { kind: "thinking", label: "t", detail: "t" },
      { kind: "thinking", label: "t", detail: "t" },
    ];
    const rows = groupRows(entriesOf(run));
    expect(rows).toHaveLength(4);
    const g = rows.find((r) => "group" in r);
    expect(g && "group" in g && g.group.thinking).toBe(2);
    expect(g && "group" in g && g.group.shell).toBe(1);
    expect(g && "group" in g && g.group.ms).toBe(70);
  });
});

describe("request info and totals", () => {
  const steps: Step[] = [
    { kind: "assistant", label: "a", detail: "a", messageId: "m1", tokens: tokens(7), cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, context: 100, ts: 1000 },
    tool("Read", { messageId: "m1" }),
    { kind: "assistant", label: "b", detail: "b", messageId: "m2", tokens: tokens(3), context: 160, ts: 5000 },
  ];

  test("groups steps of one request and computes the context delta", () => {
    const info = infoOf(steps);
    expect(info[1]!.head).toBe(0);
    expect(info[0]!.members).toEqual([0, 1]);
    expect(info[2]!.delta).toBe(60);
  });

  test("totals count unpriced tokens apart", () => {
    const t = totalsOf(steps);
    expect(t.turns).toBe(2);
    expect(t.output).toBe(10);
    expect(t.cost).toBe(3);
    expect(t.unpricedTokens).toBe(19);
    expect(t.peakContext).toBe(160);
    expect(t.spanMs).toBe(4000);
  });
});

describe("agent links", () => {
  const steps: Step[] = [
    tool("Agent", { toolUseId: "tu1", detail: "Result\nagentId: abc123", subagent: { description: "Check" } }),
    user("hi", { source: "agent", detail: '<msg from="abc123">' }),
    user("done", { source: "task", notice: { toolUseId: "tu1" } }),
    user("other", { source: "agent", detail: '<msg from="zzz">' }),
  ];

  test("links launch, message and result by agent id", () => {
    expect(agentLinks(steps, 0).map((l) => [l.i, l.role])).toEqual([
      [1, "Report"],
      [2, "Done"],
    ]);
    expect(agentLinks(steps, 2).map((l) => l.role)).toEqual(["Launch", "Report"]);
    expect(agentLinks(steps, 3)).toEqual([]);
  });
});

describe("files and diffs", () => {
  const steps: Step[] = [
    user("first"),
    tool("Edit", { file: "a.ts", edits: [{ old: "one\ntwo", new: "one\nthree\nfour" }] }),
    tool("Write", { file: "b.ts", edits: [{ old: "", new: "x\ny" }] }),
    tool("Read", { file: "a.ts", readRange: { offset: 1, limit: 10 }, resultChars: 400 }),
    user("second"),
    tool("Bash", { area: "shell", shellFiles: [{ op: "delete", path: "c.ts" }] }),
  ];

  test("line diff and change size", () => {
    expect(lineDiff("one\ntwo", "one\nthree\nfour").map((l) => l.kind)).toEqual(["same", "del", "add", "add"]);
    expect(changeSize("one\ntwo", "one\nthree\nfour")).toEqual({ added: 2, removed: 1 });
  });

  test("files with counts, kinds and ranges", () => {
    const files = filesOf(steps);
    const a = files.find((f) => f.file === "a.ts")!;
    expect([a.kind, a.added, a.removed, a.reads, a.ranges]).toEqual(["modified", 2, 1, 1, ["1-10"]]);
    expect(files.find((f) => f.file === "b.ts")!.kind).toBe("created");
    expect(files.find((f) => f.file === "c.ts")!.kind).toBe("deleted");
  });

  test("filters by kind and prompt turn", () => {
    const files = filesOf(steps);
    expect(filterFiles(files, "edited").map((f) => f.file).sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(filterFiles(files, "read").map((f) => f.file)).toEqual(["a.ts"]);
    expect(filterFiles(files, "shell").map((f) => f.file)).toEqual(["c.ts"]);
    expect(filterFiles(files, "all", 4).map((f) => f.file)).toEqual(["c.ts"]);
  });
});

describe("prompts and stats", () => {
  const steps: Step[] = [
    user("p1"),
    { kind: "assistant", label: "a", detail: "a", tokens: tokens(5), cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, context: 10, model: "claude-sonnet-5-5" },
    tool("Read", { resultChars: 40, error: true }),
    user("p2 longer"),
    tool("Read", { resultChars: 80 }),
  ];

  test("per prompt totals", () => {
    const p = promptsOf(steps);
    expect(p).toHaveLength(2);
    expect([p[0]!.steps, p[0]!.tools, p[0]!.errors, p[0]!.outputTokens, p[0]!.cost]).toEqual([3, 1, 1, 5, 2]);
  });

  test("stats", () => {
    const st = statsOf(steps);
    expect([st.steps, st.toolCalls, st.errors]).toEqual([5, 2, 1]);
    expect(st.tools[0]).toMatchObject({ tool: "Read", calls: 2, errors: 1, resultTokens: 30 });
    expect(st.models[0]).toMatchObject({ model: "sonnet 5.5", steps: 1 });
    expect(st.heaviest[0]!.tokens).toBe(20);
    expect(st.prompts).toMatchObject({ count: 2, longest: 9 });
    expect(st.kindCost.find((k) => k.kind === "output")).toMatchObject({ tokens: 5, cost: 1 });
  });
});
