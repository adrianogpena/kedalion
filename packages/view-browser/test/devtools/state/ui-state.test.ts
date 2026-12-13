import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { timing } from "../../../../ui/src/core/internal";
import { fakeFetch, json, restoreFetch } from "../../../../ui/test/core/fakes";
import { useDom } from "../../../../ui/test/dom";
import { loadDevtoolsState, saveDevtoolsState, UI_STATE_KEY } from "../../../src/devtools/ui-state";

useDom();

const FIRST = { open: false, side: "right", width: 480, height: 320, tab: "elements" } as const;
const debounce = timing.uiStateDebounceMs;
let stored: unknown = null;
let fail = false;
const puts: unknown[] = [];

beforeAll(() => {
  timing.uiStateDebounceMs = 0;
  fakeFetch((call) => {
    if (fail) return json(500, {});
    if (call.path === "/api/ui.state.get") return json(200, { value: stored });
    puts.push(call.body);
    return json(200, { ok: true });
  });
});

afterAll(() => {
  timing.uiStateDebounceMs = debounce;
  restoreFetch();
});

describe("devtools ui state", () => {
  test("first use and a failed read give the defaults", async () => {
    expect(await loadDevtoolsState()).toEqual(FIRST);
    fail = true;
    expect(await loadDevtoolsState()).toEqual(FIRST);
    fail = false;
  });

  test("clamps ranges and replaces unknown values", async () => {
    stored = { devtools: { open: true, side: "left", width: 10, height: 5000, tab: "nope" } };
    expect(await loadDevtoolsState()).toEqual({ open: true, side: "right", width: 280, height: 900, tab: "elements" });
    stored = { devtools: { open: false, side: "bottom", width: 600, height: 200, tab: "network" } };
    expect(await loadDevtoolsState()).toEqual({ open: false, side: "bottom", width: 600, height: 200, tab: "network" });
  });

  test("saving keeps other members and the newest state wins", async () => {
    stored = { other: 1, devtools: FIRST };
    saveDevtoolsState({ ...FIRST, open: true });
    saveDevtoolsState({ ...FIRST, open: true, tab: "console" });
    await new Promise((r) => setTimeout(r, 30));
    expect(puts).toEqual([{ key: UI_STATE_KEY, value: { other: 1, devtools: { ...FIRST, open: true, tab: "console" } } }]);
  });
});
