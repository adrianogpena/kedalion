import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentsPendingOf,
  cacheStateOf,
  contextPercentOf,
  createTailer,
  decodeFolderName,
  encodeFolderName,
  lastResponse,
  listTranscripts,
  matchProject,
  parseTranscript,
  pickListed,
  tryParseTranscript,
  updateTally,
  type TailParser,
} from "../../src/ext/g6";

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
const jl = (...l: unknown[]) => `${l.map((x) => JSON.stringify(x)).join("\n")}\n`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(folder = "C--x-app") {
  dir = mkdtempSync(join(tmpdir(), "tr-"));
  const p = join(dir, "projects", folder);
  mkdirSync(p, { recursive: true });
  return p;
}
const stat = (f: string) => {
  const s = statSync(f);
  return { size: s.size, mtime: s.mtimeMs };
};

describe("folder names", () => {
  test("encode and decode", () => {
    expect(encodeFolderName("C:\\x\\my app")).toBe("C--x-my-app");
    expect(decodeFolderName("C--x-app")).toBe("C:\\x\\app");
    expect(decodeFolderName("-home-me")).toBe("/home/me");
  });
});

describe("parseTranscript", () => {
  test("skips synthetic turns, reads cwd, branch, model, title and prompt keys", () => {
    const p = setup();
    const f = join(p, "s1.jsonl");
    writeFileSync(
      f,
      jl(
        { type: "user", cwd: "C:\\x\\app", gitBranch: "main", message: { content: "<command-name>/clear</command-name>" } },
        { type: "user", isMeta: true, message: { content: "meta" } },
        { type: "user", message: { content: [{ type: "tool_result", content: "r" }] } },
        { type: "user", isSidechain: true, message: { content: "side" } },
        { type: "user", message: { content: "Fix  the\nbug" } },
        { type: "assistant", message: { model: "<synthetic>" } },
        { type: "assistant", message: { model: "claude-opus" } },
        { type: "ai-title", aiTitle: "Ai" },
        { type: "custom-title", customTitle: "Mine" },
      ),
    );
    const r = parseTranscript(f, stat(f));
    expect(r).toMatchObject({ id: "s1", path: f, cwd: "C:\\x\\app", gitBranch: "main", model: "claude-opus", firstPrompt: "Fix the bug", title: "Mine", aiTitle: "Ai", customTitle: "Mine" });
    expect(r.promptKeys).toEqual(["Fix the bug"]);
  });

  test("falls back to the decoded folder name; summary title", () => {
    const p = setup();
    const f = join(p, "s.jsonl");
    writeFileSync(f, jl({ type: "user", message: { content: "one" } }, { type: "summary", summary: "T" }));
    expect(parseTranscript(f, stat(f))).toMatchObject({ cwd: "C:\\x\\app", title: "T" });
  });

  test("answered slash command names the session; /clear alone is not a session", () => {
    const p = setup();
    const a = join(p, "cmd.jsonl");
    writeFileSync(a, jl({ type: "user", cwd: "C:\\x\\app", message: { content: "<command-message>x</command-message>\n<command-name>/plan-orchestration</command-name>\n<command-args>do it</command-args>" } }, { type: "user", isMeta: true, message: { content: "expanded" } }));
    expect(tryParseTranscript(a, stat(a))).toMatchObject({ firstPrompt: "/plan-orchestration do it", title: null });
    const b = join(p, "clear.jsonl");
    writeFileSync(b, jl({ type: "user", message: { content: "<command-name>/clear</command-name>" } }));
    expect(tryParseTranscript(b, stat(b))).toBeNull();
    expect(() => parseTranscript(b, stat(b))).toThrow();
    const c = join(p, "noanswer.jsonl");
    writeFileSync(c, jl({ type: "user", message: { content: "<command-name>/foo</command-name>" } }));
    expect(tryParseTranscript(c, stat(c))).toBeNull();
  });

  test("all-sidechain file is not a session", () => {
    const p = setup();
    const f = join(p, "s3.jsonl");
    writeFileSync(f, jl({ type: "user", isSidechain: true, cwd: "C:\\x", message: { content: "sub" } }));
    expect(tryParseTranscript(f, stat(f))).toBeNull();
  });

  test("large file: head drops its partial line, title from the tail", () => {
    const p = setup();
    const f = join(p, "big.jsonl");
    let body = jl({ type: "user", cwd: "C:\\x\\app", message: { content: "start" } });
    for (let i = 0; i < 3000; i++) body += jl({ type: "assistant", message: { model: "claude-a", content: "x".repeat(100) } });
    body += jl({ type: "ai-title", aiTitle: "Late title" }, { type: "assistant", message: { model: "claude-late" } });
    writeFileSync(f, body);
    expect(statSync(f).size).toBeGreaterThan(200 * 1024);
    expect(parseTranscript(f, stat(f))).toMatchObject({ firstPrompt: "start", title: "Late title", model: "claude-late" });
  });
});

describe("listTranscripts", () => {
  test("ignores agent files and invalid ids", () => {
    const p = setup();
    for (const n of ["a.jsonl", "agent-1.jsonl", "b.c-d.jsonl", "..x.jsonl", "notes.txt"]) writeFileSync(join(p, n), "{}\n");
    expect(listTranscripts(dir).map((f) => f.id).sort()).toEqual(["a", "b.c-d"]);
  });

  test("scan limit keeps the newest N per folder plus the keep set; project folder prefix", () => {
    const p = setup("C--x-app");
    const other = join(dir, "projects", "C--other");
    mkdirSync(other);
    const sub = join(dir, "projects", "C--X-App-sub");
    mkdirSync(sub);
    for (let i = 0; i < 5; i++) {
      const f = join(p, `s${i}.jsonl`);
      writeFileSync(f, "{}\n");
      utimesSync(f, 1000 + i, 1000 + i);
    }
    writeFileSync(join(other, "o.jsonl"), "{}\n");
    writeFileSync(join(sub, "q.jsonl"), "{}\n");
    const ids = (o: Parameters<typeof listTranscripts>[1]) => listTranscripts(dir, o).map((f) => f.id).sort();
    expect(ids({ limit: 2, projectPaths: ["C:\\x\\app"] })).toEqual(["q", "s3", "s4"]);
    expect(ids({ limit: 2, keep: new Set(["s0"]), projectPaths: ["C:\\x\\app"] })).toEqual(["q", "s0", "s3", "s4"]);
    expect(ids({})).toEqual(["o", "q", "s0", "s1", "s2", "s3", "s4"]);
  });

  test("a missing account dir lists nothing", () => {
    expect(listTranscripts(join(tmpdir(), "no-such-dir-g6"))).toEqual([]);
  });
});

describe("pickListed", () => {
  test("duplicate id: newest mtime wins, tie goes to active then default", () => {
    const rows = [
      { id: "a", account: "d", mtime: 1 },
      { id: "a", account: "w", mtime: 5 },
      { id: "b", account: "d", mtime: 3 },
      { id: "b", account: "w", mtime: 3 },
      { id: "c", account: "x", mtime: 3 },
      { id: "c", account: "d", mtime: 3 },
    ];
    expect(pickListed(rows, { active: "w", default: "d" }).get("a")?.account).toBe("w");
    expect(pickListed(rows, { active: "w", default: "d" }).get("b")?.account).toBe("w");
    expect(pickListed(rows, { active: "d", default: "w" }).get("b")?.account).toBe("d");
    expect(pickListed(rows, { default: "d" }).get("c")?.account).toBe("d");
    expect(pickListed(rows).size).toBe(3);
  });
});

describe("matchProject", () => {
  test("equals or under, longest wins, case-insensitive when asked", () => {
    const projects = [{ path: "C:\\X\\App" }, { path: "C:\\X\\App\\sub" }];
    expect(matchProject("c:\\x\\app", projects, true)).toBe("C:\\X\\App");
    expect(matchProject("c:\\x\\app\\sub\\deep", projects, true)).toBe("C:\\X\\App\\sub");
    expect(matchProject("c:\\x\\application", projects, true)).toBeNull();
    expect(matchProject("c:\\x\\app", projects, false)).toBeNull();
  });
});

describe("updateTally", () => {
  const u = (i: number, o: number, cc: number, cr: number) => ({ input_tokens: i, output_tokens: o, cache_creation_input_tokens: cc, cache_read_input_tokens: cr });

  test("repeated message id counts once; appended bytes only; partial line waits", () => {
    const p = setup();
    const f = join(p, "s.jsonl");
    writeFileSync(
      f,
      jl(
        { type: "user", message: { content: "Hi" } },
        { type: "assistant", message: { id: "m1", model: "claude-opus", usage: u(10, 1, 100, 0) } },
        { type: "assistant", message: { id: "m1", model: "claude-opus", usage: u(10, 5, 100, 0) } },
      ),
    );
    const a = updateTally(f, statSync(f).size, null);
    expect(a.tokens).toBe(115);
    expect(a.lastContext).toBe(110);
    appendFileSync(f, jl({ type: "assistant", message: { id: "m2", usage: u(2, 3, 0, 39_890) } }) + '{"type":"assistant","mess');
    const b = updateTally(f, statSync(f).size, a);
    expect(b.tokens).toBe(115 + 39_895);
    expect(b.offset).toBeLessThan(statSync(f).size);
    appendFileSync(f, 'age":{"id":"m3","usage":{"input_tokens":1}}}\n');
    expect(updateTally(f, statSync(f).size, b).tokens).toBe(115 + 39_895 + 1);
  });

  test("uuid is the id without a message id; invalid numbers count 0; sidechain keeps lastContext", () => {
    const p = setup();
    const f = join(p, "s.jsonl");
    writeFileSync(
      f,
      jl(
        { type: "assistant", uuid: "u1", message: { usage: u(5, 5, 0, 0) } },
        { type: "assistant", uuid: "u1", message: { usage: u(5, 7, 0, 0) } },
        { type: "assistant", uuid: "u2", message: { usage: { input_tokens: -3, output_tokens: "x" } } },
        { type: "assistant", uuid: "u3", isSidechain: true, message: { usage: u(1000, 0, 0, 0) } },
      ),
    );
    const t = updateTally(f, statSync(f).size, null);
    expect(t.tokens).toBe(12 + 1000);
    expect(t.lastContext).toBe(0);
  });

  test("a shrunk file restarts", () => {
    const p = setup();
    const f = join(p, "s.jsonl");
    writeFileSync(f, jl({ type: "assistant", message: { id: "m1", usage: u(100, 100, 0, 0) } }, { type: "assistant", message: { id: "m2", usage: u(100, 100, 0, 0) } }));
    const a = updateTally(f, statSync(f).size, null);
    expect(a.tokens).toBe(400);
    writeFileSync(f, jl({ type: "assistant", message: { id: "m1", usage: u(1, 1, 0, 0) } }));
    const b = updateTally(f, statSync(f).size, a);
    expect(b.tokens).toBe(2);
    expect(b.offset).toBe(statSync(f).size);
  });

  test("a file larger than one chunk is read in chunks", () => {
    const p = setup();
    const f = join(p, "s.jsonl");
    const line = jl({ type: "assistant", message: { id: "x", usage: u(1, 0, 0, 0), content: "y".repeat(1000) } });
    let body = "";
    for (let i = 0; i < 1500; i++) body += line.replace('"id":"x"', `"id":"m${i}"`);
    writeFileSync(f, body);
    expect(statSync(f).size).toBeGreaterThan(1024 * 1024);
    const t = updateTally(f, statSync(f).size, null);
    expect(t.tokens).toBe(1500);
    expect(t.offset).toBe(statSync(f).size);
  });
});

describe("contextPercentOf", () => {
  test("claude models only; window rules", () => {
    expect(contextPercentOf("claude-opus", 39_900)).toBe(20);
    expect(contextPercentOf("gpt-5", 39_900)).toBeNull();
    expect(contextPercentOf(null, 100)).toBeNull();
    expect(contextPercentOf("claude-opus", 0)).toBeNull();
    expect(contextPercentOf("claude-opus", 300_000)).toBe(30);
    expect(contextPercentOf("claude-opus[1m]", 100_000)).toBe(10);
    expect(contextPercentOf("claude-opus", 100_000, 400_000)).toBe(25);
    expect(contextPercentOf("claude-opus", 100_000, 50_000)).toBe(50);
    expect(contextPercentOf("claude-opus", 250_000, 200_000)).toBe(25);
  });
});

describe("cacheStateOf", () => {
  const reply = (ts: string, cache_creation?: object) => ({ type: "assistant", timestamp: ts, message: { usage: { input_tokens: 1, ...(cache_creation ? { cache_creation } : {}) } } });
  test("newest reply time, ttl from the newest cache write", () => {
    dir = mkdtempSync(join(tmpdir(), "cache-"));
    const f = join(dir, "t.jsonl");
    writeFileSync(f, jl(reply("2026-01-01T10:00:00.000Z", { ephemeral_1h_input_tokens: 500, ephemeral_5m_input_tokens: 0 }), reply("2026-01-01T10:05:00.000Z", { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 }), { type: "user", timestamp: "2026-01-01T10:06:00.000Z" }));
    expect(cacheStateOf(f, statSync(f).size)).toEqual({ lastRequestAt: Date.parse("2026-01-01T10:05:00.000Z"), ttlMs: 3_600_000 });
    writeFileSync(f, jl(reply("2026-01-01T10:00:00.000Z", { ephemeral_5m_input_tokens: 9 })));
    expect(cacheStateOf(f, statSync(f).size)).toEqual({ lastRequestAt: Date.parse("2026-01-01T10:00:00.000Z"), ttlMs: 300_000 });
    writeFileSync(f, jl(reply("2026-01-01T10:00:00.000Z")));
    expect(cacheStateOf(f, statSync(f).size)?.ttlMs).toBe(300_000);
    writeFileSync(f, jl({ type: "user", timestamp: "2026-01-01T10:00:00.000Z" }));
    expect(cacheStateOf(f, statSync(f).size)).toBeNull();
  });
});

describe("agentsPendingOf", () => {
  test("pending agents or workflows with no later turn", () => {
    dir = mkdtempSync(join(tmpdir(), "ap-"));
    const f = join(dir, "s.jsonl");
    const check = (...entries: object[]) => {
      writeFileSync(f, entries.map((e) => JSON.stringify(e)).join("\n"));
      return agentsPendingOf(f, statSync(f).size);
    };
    const turn = (extra: object) => ({ type: "system", subtype: "turn_duration", ...extra });
    expect(check(turn({ pendingBackgroundAgentCount: 2 }))).toBe(2);
    expect(check(turn({ pendingWorkflowCount: 1 }), { type: "assistant", isSidechain: true }, { type: "user", isMeta: true }, { type: "user", message: { content: "<local-command-stdout></local-command-stdout>" } })).toBe(1);
    expect(check(turn({ pendingBackgroundAgentCount: 2 }), { type: "user", message: { content: "<task-notification>" } })).toBe(0);
    expect(check(turn({ pendingBackgroundAgentCount: 2 }), turn({}))).toBe(0);
    expect(check({ type: "assistant" })).toBe(0);
  });
});

describe("lastResponse", () => {
  test("last assistant entry with text, blocks joined by a blank line", () => {
    dir = mkdtempSync(join(tmpdir(), "lr-"));
    const f = join(dir, "s.jsonl");
    writeFileSync(
      f,
      jl(
        { type: "assistant", message: { content: [{ type: "text", text: "old" }] } },
        { type: "assistant", message: { content: [{ type: "text", text: "A" }, { type: "tool_use", name: "X" }, { type: "text", text: "B" }] } },
        { type: "assistant", message: { content: [{ type: "thinking", thinking: "t" }] } },
        { type: "user", message: { content: "q" } },
      ),
    );
    expect(lastResponse(f)).toBe("A\n\nB");
    writeFileSync(f, jl({ type: "user", message: { content: "q" } }));
    expect(lastResponse(f)).toBeNull();
    expect(lastResponse(join(dir, "none.jsonl"))).toBeNull();
  });
});

describe("createTailer", () => {
  const fake = () => {
    const parsers: { lines: string[] }[] = [];
    const make = (): TailParser => {
      const p = { lines: [] as string[] };
      parsers.push(p);
      return { push: (l) => void p.lines.push(l), steps: () => p.lines.map((l) => JSON.parse(l)) };
    };
    return { make, parsers };
  };
  const row = (n: number | string) => `${JSON.stringify({ n })}\n`;

  test("backfills, follows appends, keeps a partial line, resets on shrink", async () => {
    dir = mkdtempSync(join(tmpdir(), "tail-"));
    const f = join(dir, "s.jsonl");
    writeFileSync(f, row(1));
    const { make, parsers } = fake();
    const seen: unknown[][] = [];
    const t = createTailer(f, { parser: make, onSteps: (s) => seen.push(s), pollMs: 20 });
    expect(seen.at(-1)).toEqual([{ n: 1 }]);
    const line = row(2);
    appendFileSync(f, line.slice(0, 4));
    await wait(80);
    expect(seen.length).toBe(1);
    appendFileSync(f, line.slice(4));
    await wait(80);
    expect(seen.at(-1)).toEqual([{ n: 1 }, { n: 2 }]);
    writeFileSync(f, row(9));
    await wait(80);
    expect(seen.at(-1)).toEqual([{ n: 9 }]);
    expect(parsers.length).toBe(2);
    t.stop();
    const count = seen.length;
    appendFileSync(f, row(10));
    await wait(80);
    expect(seen.length).toBe(count);
  });

  test("window misses the file start: first line dropped; ring capped at 600", () => {
    dir = mkdtempSync(join(tmpdir(), "tail-"));
    const f = join(dir, "s.jsonl");
    let body = "";
    for (let i = 0; i < 20000; i++) body += row(`${i} ${"x".repeat(40)}`);
    writeFileSync(f, body);
    const { make, parsers } = fake();
    let got: unknown[] = [];
    const t = createTailer(f, { parser: make, onSteps: (s) => (got = s), pollMs: 1000 });
    t.stop();
    expect(got.length).toBe(600);
    expect((got.at(-1) as { n: string }).n.startsWith("19999 ")).toBe(true);
    expect(parsers[0]!.lines.every((l) => l.startsWith("{"))).toBe(true);
    expect(parsers[0]!.lines.length).toBeLessThan(20000);
  });

  test("a missing file reports nothing until it appears", async () => {
    dir = mkdtempSync(join(tmpdir(), "tail-"));
    const f = join(dir, "later.jsonl");
    const { make } = fake();
    const seen: unknown[][] = [];
    const t = createTailer(f, { parser: make, onSteps: (s) => seen.push(s), pollMs: 20 });
    expect(seen.length).toBe(0);
    writeFileSync(f, row(1));
    await wait(80);
    t.stop();
    expect(seen.at(-1)).toEqual([{ n: 1 }]);
  });
});
