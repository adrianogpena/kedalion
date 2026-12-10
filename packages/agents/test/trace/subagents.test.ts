import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJournal, parseTrace, subagentFile, subagentsOf, summarize } from "../../src/ext/g7";

const j = (o: unknown) => JSON.stringify(o);
const root = mkdtempSync(join(tmpdir(), "kedalion-subagents-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const transcript = (pending: boolean) =>
  [
    j({ type: "user", isSidechain: true, timestamp: "2026-11-01T10:00:00Z", message: { content: "[Workflow harness — computed task] preamble\nThe computed task text follows:\n  Find bugs\n  in a.ts" } }),
    j({ type: "assistant", isSidechain: true, timestamp: "2026-11-01T10:00:05Z", message: { id: "m1", model: "claude-sonnet-5-5", usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 }, content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } }] } }),
    ...(pending
      ? []
      : [
          j({ type: "user", isSidechain: true, timestamp: "2026-11-01T10:00:06Z", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "no" }] } }),
          j({ type: "assistant", isSidechain: true, timestamp: "2026-11-01T10:00:09Z", message: { id: "m2", model: "claude-sonnet-5-5", content: [{ type: "text", text: "All good" }] } }),
        ]),
  ].join("\n");

test("summarize: prompt without the harness preamble, last reply, calls, errors, the call it waits on", () => {
  const done = summarize(parseTrace(transcript(false)) as never);
  expect(done).toMatchObject({ prompt: "Find bugs\nin a.ts", result: "All good", toolUses: 1, errors: 1, tokens: 115, model: "claude-sonnet-5-5", finished: true, endedAt: Date.parse("2026-11-01T10:00:09Z") });
  expect(done.current).toBeUndefined();
  expect(summarize(parseTrace(transcript(true)) as never)).toMatchObject({ current: "Read(a.ts)", finished: false });
});

test("summarize cuts prompt at 4,000 and result at 2,000 chars", () => {
  const long = [
    j({ type: "user", message: { content: "p".repeat(5000) } }),
    j({ type: "assistant", message: { content: [{ type: "text", text: "r".repeat(3000) }] } }),
  ].join("\n");
  const s = summarize(parseTrace(long) as never);
  expect(s.prompt!.length).toBe(4001);
  expect(s.result!.length).toBe(2001);
});

test("parseJournal pairs started and result records, in start order", () => {
  const text = [j({ type: "launched" }), j({ type: "started", agentId: "a1", label: "one", phase: "P" }), j({ type: "started", agentId: "a2", label: "two" }), j({ type: "result", agentId: "a1", result: { status: "failed", error: "boom" } }), "bad"].join("\n");
  expect(parseJournal(text)).toEqual([{ agentId: "a1", label: "one", phase: "P", status: "failed", result: "boom" }, { agentId: "a2", label: "two", status: "running" }]);
});

test("subagentsOf reads launched agents and workflow runs; stopped when the session is not running", () => {
  const session = join(root, "s1.jsonl");
  writeFileSync(session, "");
  const sub = join(root, "s1", "subagents");
  const run = join(sub, "workflows", "wf_1");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(sub, "agent-x.jsonl"), transcript(false));
  writeFileSync(join(sub, "agent-x.meta.json"), j({ agentType: "Explore", description: "look", finished: true }));
  writeFileSync(join(sub, "agent-y.jsonl"), transcript(true));
  writeFileSync(join(run, "agent-a1.jsonl"), transcript(true));
  writeFileSync(join(run, "agent-a1.meta.json"), j({ agentType: "general-purpose", workflowPhase: "P", model: "sonnet" }));
  writeFileSync(join(run, "agent-a2.jsonl"), transcript(true));
  writeFileSync(join(run, "journal.jsonl"), [j({ type: "started", agentId: "a1", label: "one", phase: "P" }), j({ type: "started", agentId: "a2", label: "two" }), j({ type: "result", agentId: "a2", result: { text: "fin" } })].join("\n"));
  const rows = (running: boolean) => subagentsOf(session, { sessionRunning: running }).map((a) => [a.agentId, a.runId, a.type, a.description, a.phase, a.status, a.current, a.label]);
  expect(rows(true)).toEqual([
    ["x", undefined, "Explore", "look", undefined, "done", undefined, "look"],
    ["y", undefined, undefined, undefined, undefined, "running", "Read(a.ts)", "y"],
    ["a1", "wf_1", "general-purpose", "one", "P", "running", "Read(a.ts)", "one"],
    ["a2", "wf_1", undefined, "two", undefined, "done", "Read(a.ts)", "two"],
  ]);
  expect(rows(false).map((r) => r[5])).toEqual(["done", "stopped", "stopped", "done"]);
  const a2 = subagentsOf(session, { sessionRunning: true }).find((a) => a.agentId === "a2")!;
  expect(a2.result).toBe("fin");
  expect(a2.prompt).toBe("Find bugs\nin a.ts");
  expect(subagentFile(session, "a1", "wf_1")).toBe(join(run, "agent-a1.jsonl"));
  expect(subagentFile(session, "../x")).toBeNull();
  expect(subagentFile(session, "a1", "..")).toBeNull();
  expect(subagentFile(session, "nope")).toBeNull();
});
