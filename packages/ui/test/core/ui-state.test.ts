import { afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { flushUiState, saveUiState } from "../../src/core/ui-state";
import { fakeFetch, json, restoreFetch, stubBrowser } from "./fakes";

beforeAll(() => stubBrowser("http://127.0.0.1:27610/"));
afterEach(() => restoreFetch());

test("flush sends every waiting key once and waits for the answers", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { calls } = fakeFetch(async () => {
    await gate;
    return json(200, { ok: true });
  });
  saveUiState("a", 1);
  saveUiState("b", 1);
  saveUiState("b", 2);
  let done = false;
  const flush = flushUiState().then(() => (done = true));
  await new Promise((r) => setTimeout(r, 10));
  expect(calls.map((c) => c.body)).toEqual([
    { key: "a", value: 1 },
    { key: "b", value: 2 },
  ]);
  expect(done).toBe(false);
  release();
  await flush;
  expect(done).toBe(true);
});

test("a failed flush only warns", async () => {
  fakeFetch(() => json(500, { kind: "internal", code: "internal", message: "x", detail: null, params: {} }));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  saveUiState("a", 1);
  await flushUiState();
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});
