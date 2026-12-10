import { expect, test } from "bun:test";
import { createTraceParser, parseTrace } from "../../src/ext/g7";

const j = (o: unknown) => JSON.stringify(o);
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 };

const jsonl = [
  j({ type: "user", message: { content: "fix the bug\nplease" } }),
  j({ type: "assistant", message: { content: [{ type: "text", text: "On it." }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } }, { type: "tool_use", id: "t2", name: "Bash", input: { command: "ls" } }, { type: "tool_use", id: "t3" }] } }),
  j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }, { type: "tool_result", tool_use_id: "t2", is_error: true, content: [] }, { type: "tool_result", tool_use_id: "zz", content: "orphan" }] } }),
  j({ type: "summary" }),
  '{"type":"assis',
].join("\n");

test("parses steps in order and attaches results", () => {
  const s = parseTrace(jsonl);
  expect(s.map((x) => x.kind)).toEqual(["user", "assistant", "tool", "tool", "tool"]);
  expect(s[0]!.label).toBe("fix the bug");
  expect(s[0]!.detail).toBe("fix the bug\nplease");
  expect(s[0]!.area).toBe("you");
  expect(s[2]!.label).toBe("Read(a.ts)");
  expect(s[2]!.detail).toContain("Result: ok");
  expect(s[3]!.detail).toContain("Error: (empty)");
  expect(s[3]!.error).toBe(true);
  expect(s[4]!.label).toBe("tool");
  expect(s[4]!.area).toBe("shell");
  expect(s[4]!.detail).toBe("tool\nundefined");
});

test("caps labels at 72 chars", () => {
  const s = parseTrace(j({ type: "user", message: { content: "x".repeat(200) } }));
  expect(s[0]!.label.length).toBe(72);
});

test("shell turns become shell-sourced steps with readable text", () => {
  const s = parseTrace(
    [
      j({ type: "user", message: { content: "<bash-input>git pull</bash-input>" } }),
      j({ type: "user", message: { content: "<bash-stdout>Already up to date.</bash-stdout><bash-stderr></bash-stderr>" } }),
    ].join("\n"),
  );
  expect(s.map((x) => [x.source, x.label])).toEqual([["shell", "! git pull"], ["shell", "Already up to date."]]);
});

test("user steps from agents and tasks carry area agents", () => {
  const s = parseTrace(
    [
      j({ type: "user", origin: { kind: "peer" }, message: { content: "hi from peer" } }),
      j({ type: "user", origin: { kind: "task-notification" }, message: { content: "<task-notification><tool-use-id>x</tool-use-id></task-notification>" } }),
      j({ type: "user", isMeta: true, message: { content: "meta" } }),
    ].join("\n"),
  );
  expect(s.map((x) => x.area)).toEqual(["agents", "agents", "you"]);
});

const fields = [
  j({ type: "user", cwd: "/p", timestamp: "2026-01-01T10:00:00.000Z", message: { content: "edit it" } }),
  j({ type: "assistant", timestamp: "2026-01-01T10:00:04.000Z", message: { id: "m1", model: "claude-x", usage, content: [{ type: "thinking", thinking: "plan it" }, { type: "text", text: "Sure." }] } }),
  j({ type: "assistant", timestamp: "2026-01-01T10:00:05.000Z", message: { id: "m1", model: "claude-x", usage, content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: "a.ts", old_string: "x", new_string: "y" } }] } }),
  j({ type: "user", timestamp: "2026-01-01T10:00:07.000Z", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }),
  j({ type: "assistant", timestamp: "2026-01-01T10:00:08.000Z", message: { id: "m2", usage, content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "ls" } }] } }),
].join("\n");

test("adds time, duration, tokens, context and thinking", () => {
  const s = parseTrace(fields);
  expect(s.map((x) => x.kind)).toEqual(["user", "thinking", "assistant", "tool", "tool"]);
  expect(s[1]!.tokens).toEqual({ input: 10, output: 5, cacheRead: 100, cacheWrite: 20 });
  expect(s[1]!.context).toBe(130);
  expect(s[1]!.contextPercent).toBe(0);
  expect(s[4]!.contextPercent).toBeUndefined();
  expect(s[1]!.durationMs).toBe(4000);
  expect(s[2]!.tokens).toBeUndefined();
  expect(s[3]!.durationMs).toBe(2000);
  expect(s[3]).toMatchObject({ tool: "Edit", file: "a.ts", toolUseId: "t1", edits: [{ old: "x", new: "y" }] });
  expect(s[3]!.pending).toBeUndefined();
  expect(s[4]).toMatchObject({ tool: "Bash", command: "ls", pending: true });
  expect(s[4]!.context).toBe(130);
});

test("cost is injected: priced when costOf answers, omitted otherwise", () => {
  const costOf = (_m: string, t: { input: number; output: number; cacheRead: number; cacheWrite: number }) => ({ input: t.input / 10, output: t.output / 5, cacheRead: 0, cacheWrite: 0 });
  expect(parseTrace(fields, { costOf })[1]!.cost).toEqual({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0 });
  expect(parseTrace(fields, { costOf: () => undefined })[1]!.cost).toBeUndefined();
  expect(parseTrace(fields)[1]!.cost).toBeUndefined();
});

test("context percent and model change", () => {
  const s = parseTrace(
    [
      j({ type: "assistant", message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 100_000 }, content: [{ type: "text", text: "a" }] } }),
      j({ type: "assistant", message: { id: "m2", model: "claude-fable-5-2", content: [{ type: "text", text: "b" }] } }),
    ].join("\n"),
  );
  expect(s[0]!.contextPercent).toBe(50);
  expect(s[1]!.modelFrom).toBe("claude-opus-5-5");
});

test("incremental parser equals parseTrace and reports cwd", () => {
  const p = createTraceParser();
  const lines = fields.split("\n");
  for (let i = 0; i < lines.length; i++) {
    p.push(lines[i]!);
    if (i === 2) expect(p.steps().at(-1)).toMatchObject({ tool: "Edit", pending: true });
  }
  expect(p.steps()).toEqual(parseTrace(fields));
  expect(p.cwd()).toBe("/p");
  const q = createTraceParser();
  for (const l of jsonl.split("\n")) q.push(l);
  expect(q.steps()).toEqual(parseTrace(jsonl));
});

test("caps edits at 20,000 chars and hits at 300", () => {
  const big = "z".repeat(25_000);
  const hits = Array.from({ length: 400 }, (_, i) => `/f/${i}.ts`).join("\n");
  const s = parseTrace(
    [
      j({ type: "assistant", message: { content: [{ type: "tool_use", id: "e", name: "Write", input: { file_path: "/a", content: big } }, { type: "tool_use", id: "g", name: "Grep", input: { pattern: "x" } }] } }),
      j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "g", content: hits }] } }),
    ].join("\n"),
  );
  expect((s[0]!.edits as Array<{ new: string }>)[0]!.new.length).toBe(20_002);
  expect((s[1]!.hits as string[]).length).toBe(300);
});

test("tool inputs and results feed extras", () => {
  const s = parseTrace(
    [
      j({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "false" } }] } }),
      j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "Exit code 1" }] } }),
      j({ type: "user", message: { content: "[Request interrupted by user]" } }),
    ].join("\n"),
  );
  expect(s[0]).toMatchObject({ exitCode: 1, error: true });
  expect(s[1]).toMatchObject({ marker: "interrupt", source: "system" });
});

test("MCP steps: area, server, labels, write, shotKb", () => {
  const s = parseTrace(
    [
      j({ type: "assistant", message: { content: [
        { type: "tool_use", id: "a", name: "mcp__kedalion-data__sql_run", input: { sql: "SELECT 1\nFROM dual" } },
        { type: "tool_use", id: "b", name: "mcp__kedalion-data__rest_send", input: { method: "post", url: "https://u:p@h.io/x?k=1" } },
        { type: "tool_use", id: "c", name: "mcp__kedalion-browser__browser_screenshot", input: {} },
        { type: "tool_use", id: "d", name: "mcp__other__thing", input: {} },
      ] } }),
      j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c", content: [{ type: "image", source: { type: "base64", data: "A".repeat(4096) } }] }] } }),
    ].join("\n"),
  );
  expect(s.map((x) => x.area)).toEqual(["mcp", "mcp", "mcp", "mcp"]);
  expect(s[0]).toMatchObject({ server: "kedalion-data", label: "sql_run(SELECT 1)" });
  expect(s[0]!.write).toBeUndefined();
  expect(s[1]).toMatchObject({ write: "POST", label: "rest_send(POST https://h.io/x?…)" });
  expect(s[2]).toMatchObject({ shotKb: 3, server: "kedalion-browser" });
  expect(s[3]!.label).toBe("thing (no input)");
});
