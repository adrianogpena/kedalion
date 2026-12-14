import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext, ViewerHandle } from "../../src/viewers/frame";

useDom();

let view: typeof import("../../src/viewers/log-view");
beforeAll(async () => {
  await import("../../../nocturne/src/log-viewer.js?w=explorer-log" as string);
  view = await import("../../src/viewers/log-view");
});

let handle: ViewerHandle | void;
afterEach(() => {
  handle?.destroy();
  document.body.replaceChildren();
});

const TEXT = "2026 INFO start\n2026 ERROR boom\n  at main\n2026 DEBUG detail\n";

async function setup(text = TEXT, partial?: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const chunk = { from: 0, to: text.length, size: text.length, mtime: 1, text, partial };
  const state = { deps: { call: async () => chunk }, workspace: { layout: { get: () => ({}) } } };
  handle = await view.logViewer({ host, state, tabId: "t", ref: { project: "p", path: "a.log" }, signal: new AbortController().signal } as unknown as ViewerContext);
  const log = host.querySelector("nc-log") as HTMLElement & { follow: boolean };
  const count = (v: string) => host.querySelector(`.nc-chip[data-v="${v}"] .nc-chip-count`)!.textContent;
  return { host, log, count };
}

describe("log lines", () => {
  test("a line without a level inherits the previous one", () => {
    const lines = view.parseLines('WARN a\n  at b\nlevel=error c\n{"level":"debug"}\r\n', "half", "INFO", 1);
    expect(lines.map((l) => [l.n, l.level, l.own])).toEqual([
      [1, "WARN", true],
      [2, "WARN", false],
      [3, "ERROR", true],
      [4, "DEBUG", true],
      [5, "DEBUG", false],
    ]);
    expect(lines.at(-1)!.partial).toBe(true);
  });

  test("the query honours case, whole word and regex", () => {
    const q = { text: "a.c", caseSensitive: false, wholeWord: false, regex: false };
    expect(view.queryRegex(q).re!.test("abc")).toBe(false);
    expect(view.queryRegex({ ...q, regex: true }).re!.test("ABC")).toBe(true);
    expect(view.queryRegex({ ...q, regex: true, caseSensitive: true }).re!.test("ABC")).toBe(false);
    expect(view.queryRegex({ ...q, text: "bo", wholeWord: true }).re!.test("boom")).toBe(false);
    expect(view.queryRegex({ ...q, text: "(", regex: true }).invalid).toBe(true);
  });
});

describe("log viewer", () => {
  test("follows by default and counts the levels", async () => {
    const { log, count } = await setup();
    expect(log.follow).toBe(true);
    expect([count("all"), count("error"), count("info"), count("debug")]).toEqual(["4", "2", "1", "1"]);
  });

  test("the follow box tracks the log", async () => {
    const { host, log } = await setup();
    log.dispatchEvent(new CustomEvent("nc-log-follow", { detail: { follow: false } }));
    expect(host.querySelector<HTMLInputElement>("input[data-follow]")!.checked).toBe(false);
  });

  test("the level chips and the query filter the lines", async () => {
    const { host, log } = await setup();
    let shown: { text: string }[] = [];
    (log as unknown as { set(l: typeof shown): void }).set = (l) => (shown = l);
    host.querySelector<HTMLElement>('.nc-chip[data-v="error"]')!.click();
    expect(shown.map((l) => l.text)).toEqual(["2026 ERROR boom", "  at main"]);
    const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
    input.value = "main";
    input.dispatchEvent(new Event("input"));
    expect(shown.map((l) => l.text)).toEqual(["  at main"]);
  });
});
