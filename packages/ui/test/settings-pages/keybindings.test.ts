import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { config } from "../../src/core/config";
import { connection } from "../../src/core/internal";
import { registerCommand } from "../../src/core/registry";
import { provide } from "../../src/core/services";
import { mountKeybindings } from "../../src/settings-pages/keybindings";
import { useDom } from "../dom";
import { fakeFetch, json, restoreFetch, stubBrowser, waitFor } from "../core/fakes";

useDom();

type Rec = Record<string, unknown>;

let store: Rec;
let calls: { path: string; body: unknown }[];
let host: HTMLElement;
let stop: (() => void) | undefined;
let offs: (() => void)[] = [];
let confirmAnswer = true;
let confirmed = 0;

const patches = () => calls.filter((c) => c.path === "/api/config.patch").map((c) => (c.body as { patch: Rec }).patch);
const flush = () => new Promise((r) => setTimeout(r, 15));
const q = <T extends HTMLElement>(sel: string) => host.querySelector(sel) as T;
const click = (el: Element) => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
const press = (el: Element, init: KeyboardEventInit) => el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));

beforeAll(() => {
  stubBrowser("http://127.0.0.1:27610/");
  provide("notify", { toast() {}, notice() {}, errorBar() {} });
  provide("ask", {
    confirm: async () => {
      confirmed++;
      return { ok: confirmAnswer };
    },
    file: async () => undefined,
  });
});

beforeEach(async () => {
  store = { keybindings: {} };
  confirmAnswer = true;
  confirmed = 0;
  config.set({ keybindings: {}, keyboard: { chordTimeout: 1500 } });
  connection.set("open");
  const f = fakeFetch((call) => {
    if (call.path === "/api/config.get") return json(200, { config: store });
    if (call.path === "/api/config.patch") {
      store = { ...store, ...(call.body as { patch: Rec }).patch };
      return json(200, { config: store });
    }
    return json(404, {});
  });
  calls = f.calls;
  offs = [
    registerCommand({ id: "a.one", title: "One", scope: "global", keys: ["Ctrl+K"], run: () => {} }),
    registerCommand({ id: "b.two", title: "Two", scope: "global", keys: ["Ctrl+K"], run: () => {} }),
    registerCommand({ id: "c.three", title: "Three", scope: "global", keys: ["Ctrl+3"], run: () => {} }),
  ];
  host = document.createElement("div");
  document.body.appendChild(host);
  stop = mountKeybindings(host);
  await flush();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  for (const o of offs) o();
  host.remove();
  restoreFetch();
});

afterAll(() => {
  config.set({});
});

test("lists every command and filters", async () => {
  expect(host.querySelectorAll(".nc-kb-row").length).toBe(3);
  const f = q<HTMLInputElement>("#sp-kb-q");
  f.value = "three";
  f.dispatchEvent(new Event("input", { bubbles: true }));
  expect(host.querySelectorAll(".nc-kb-row").length).toBe(1);
  f.value = "zzz";
  f.dispatchEvent(new Event("input", { bubbles: true }));
  expect(host.textContent).toContain("No matching command.");
});

test("a clashing default shows a conflict on both rows", () => {
  const warns = [...host.querySelectorAll(".nc-kb-warn")].map((e) => e.textContent);
  expect(warns.length).toBe(2);
  expect(warns[0]).toContain("Conflicts with");
});

test("the recorder records a chord, shows a conflict and Save stays enabled", async () => {
  click(q('[data-act="kb-edit"][data-id="c.three"][data-i="0"]'));
  const box = q("#sp-kb-box");
  press(box, { key: "k", code: "KeyK", ctrlKey: true });
  expect(q("#sp-kb-box").textContent).toBe("Ctrl+K");
  expect(q(".nc-keyrec-note").textContent).toContain("Also used by");
  expect(q<HTMLButtonElement>('[data-act="kb-save"]').disabled).toBe(false);
  press(q("#sp-kb-box"), { key: "j", code: "KeyJ", ctrlKey: true });
  click(q('[data-act="kb-save"]'));
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ keybindings: { "c.three": ["Ctrl+K Ctrl+J"] } });
});

test("Escape cancels the recorder without saving", async () => {
  click(q('[data-act="kb-edit"][data-id="c.three"][data-i="0"]'));
  press(q("#sp-kb-box"), { key: "Escape", code: "Escape" });
  expect(host.querySelector(".nc-keyrec")).toBeNull();
  await flush();
  expect(patches().length).toBe(0);
});

test("a per-row reset saves the whole map without that command", async () => {
  config.set({ keybindings: { "a.one": ["Ctrl+J"], "c.three": ["Ctrl+L"] }, keyboard: { chordTimeout: 1500 } });
  await flush();
  click(q('[data-act="kb-reset"][data-id="a.one"]'));
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ keybindings: { "c.three": ["Ctrl+L"] } });
});

test("Reset all asks first and saves an empty map", async () => {
  config.set({ keybindings: { "a.one": ["Ctrl+J"] }, keyboard: { chordTimeout: 1500 } });
  await flush();
  confirmAnswer = false;
  click(q('[data-act="kb-resetall"]'));
  await flush();
  expect(confirmed).toBe(1);
  expect(patches().length).toBe(0);
  confirmAnswer = true;
  click(q('[data-act="kb-resetall"]'));
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ keybindings: {} });
});
