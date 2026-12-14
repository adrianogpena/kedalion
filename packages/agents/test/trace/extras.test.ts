import { expect, test } from "bun:test";
import { inputExtras, mcpLabel, resultExtras } from "../../src/trace/extras";
import { noticeOf, shotUrlOf, userMarker } from "../../src/ext/g7";
import type { Step } from "../../src/trace/types";

test("tool inputs give todos, subagent and web target", () => {
  expect(inputExtras("TodoWrite", { todos: [{ content: "a", status: "completed" }, { content: "b", status: "weird" }] })).toEqual({ todos: [{ content: "a", status: "completed" }, { content: "b", status: "pending" }] });
  expect(inputExtras("Agent", { subagent_type: "Explore", description: "look", run_in_background: true })).toEqual({ subagent: { type: "Explore", description: "look", background: true } });
  expect(inputExtras("WebSearch", { query: "bun test" })).toEqual({ target: "bun test" });
  expect((inputExtras("Agent", { prompt: "p".repeat(5000) }).subagent?.prompt ?? "").length).toBe(4000);
});

test("results give exit code, denial and subagent usage, result cut at 2,000", () => {
  const bash = { kind: "tool", label: "", detail: "", tool: "Bash" } as Step;
  resultExtras(bash, "Exit code 127\nnot found", true);
  expect(bash.exitCode).toBe(127);
  const denied = { kind: "tool", label: "", detail: "", tool: "Edit" } as Step;
  resultExtras(denied, "The user doesn't want to proceed with this tool use. The tool use was rejected", true);
  expect(denied.marker).toBe("denied");
  const agent = { kind: "tool", label: "", detail: "", tool: "Agent", subagent: {} } as Step;
  resultExtras(agent, `report\n<usage>total_tokens: 1200\ntool_uses: 4\nduration_ms: 9000</usage>${"x".repeat(3000)}`, false);
  expect(agent.subagent).toMatchObject({ tokens: 1200, toolUses: 4, durationMs: 9000 });
  expect(agent.subagent?.result?.length).toBe(2000);
});

test("markers and task notifications", () => {
  expect(userMarker("[Request interrupted by user]")).toBe("interrupt");
  expect(userMarker("This session is being continued from a previous conversation")).toBe("continued");
  expect(noticeOf("<task-notification><tool-use-id>tu1</tool-use-id><status>completed</status><summary>ok</summary><usage><subagent_tokens>31</subagent_tokens><tool_uses>2</tool_uses><duration_ms>50</duration_ms></usage></task-notification>")).toEqual({ toolUseId: "tu1", status: "completed", summary: "ok", tokens: 31, toolUses: 2, durationMs: 50 });
});

test("a Workflow call is a background group named by its script meta; its result gives the run id", () => {
  const script = "export const meta = {\n  name: 'review-changes',\n  description: 'Review the diff, verify each finding',\n  phases: [{ title: 'Review' }, { title: \"Verify\", detail: 'x' }],\n}\nphase('Review')";
  expect(inputExtras("Workflow", { script })).toEqual({ subagent: { type: "workflow", background: true, description: "Review the diff, verify each finding", workflow: { name: "review-changes", phases: ["Review", "Verify"] } } });
  expect(inputExtras("Workflow", { scriptPath: "C:/x/workflows/scripts/tcr-dry-run-wf_2dbf0b4b-481.js" })).toMatchObject({ subagent: { description: "tcr-dry-run", workflow: { name: "tcr-dry-run" } } });
  const step = { kind: "tool", label: "", detail: "", tool: "Workflow", ...inputExtras("Workflow", { script }) } as Step;
  resultExtras(step, "Workflow launched in background.", false, { runId: "wf_2dbf0b4b-481", workflowName: "other" });
  expect(step.subagent).toMatchObject({ workflow: { runId: "wf_2dbf0b4b-481", name: "review-changes" } });
  expect(step.subagent?.result).toBeUndefined();
  const agent = { kind: "tool", label: "", detail: "", tool: "Agent", subagent: {} } as Step;
  resultExtras(agent, "launched", false, { agentId: "a08fad9d7546121bf" });
  const odd = { ...agent, subagent: {} } as Step;
  resultExtras(odd, "launched", false, { agentId: "../x" });
  expect(agent.subagent?.agentId).toBe("a08fad9d7546121bf");
  expect(odd.subagent?.agentId).toBeUndefined();
});

test("MCP extras: server and write kinds", () => {
  expect(inputExtras("mcp__kedalion-data__sql_write", {})).toEqual({ server: "kedalion-data", write: "write" });
  expect(inputExtras("mcp__kedalion-data__rest_send", { method: "DELETE" })).toEqual({ server: "kedalion-data", write: "DELETE" });
  expect(inputExtras("mcp__kedalion-data__rest_send", { method: "GET" })).toEqual({ server: "kedalion-data" });
  expect(inputExtras("Read", {})).toEqual({});
});

test("MCP labels show the useful argument", () => {
  const l = (tool: string, input: unknown, server = "kedalion-data") => mcpLabel(`mcp__${server}__${tool}`, input);
  expect(l("sql_run", { sql: "select 1\nfrom dual" })).toBe("sql_run(select 1)");
  expect(l("rest_send", { method: "GET", url: "https://h.io/a?x=1" })).toBe("rest_send(GET https://h.io/a?…)");
  expect(l("kube_get", { kind: "pods", namespace: "dev" })).toBe("kube_get(pods -n dev)");
  expect(l("kube_logs", { pod: "api-1", namespace: "dev", tail: 50 })).toBe("kube_logs(api-1 -n dev (tail 50))");
  const b = (tool: string, input: unknown) => l(tool, input, "kedalion-browser");
  expect(b("browser_click", { text: "Save" })).toBe('browser_click("Save")');
  expect(b("browser_type", { label: "Name", text: "hello" })).toBe('browser_type("Name" ← 5 chars)');
  expect(b("browser_fill", { selector: "#q", value: "abc" })).toBe("browser_fill(#q ← 3 chars)");
  expect(b("browser_click", { ref: "e3" })).toBe("browser_click(#e3)");
  expect(b("browser_click", { x: 4, y: 9 })).toBe("browser_click((4, 9))");
  expect(b("browser_wait_for", { idle: true })).toBe("browser_wait_for(idle)");
  expect(b("browser_snapshot", { section: "grid" })).toBe("browser_snapshot(grid)");
  expect(l("other", { a: 1, b: "first" }, "x")).toBe("other(first)");
  expect(l("other", {}, "x")).toBe("other (no input)");
});

test("a screenshot is read from its tool result as a data url", () => {
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
  const line = JSON.stringify({ message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [image] }] } });
  expect(shotUrlOf(line, "t1")).toBe("data:image/png;base64,AAAA");
  expect(shotUrlOf(line, "t2")).toBeUndefined();
});
