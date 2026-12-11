import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { config, configError, schema } from "../../src/core/config";
import { connection } from "../../src/core/internal";
import { registerSettingsPage } from "../../src/core/registry";
import { mountSettings } from "../../src/settings";
import { registerRowExtras } from "../../src/settings/row-extras";
import { useDom } from "../dom";
import { fakeFetch, json, restoreFetch, stubBrowser, waitFor } from "../core/fakes";

useDom();

type Rec = Record<string, unknown>;

const field = (key: string, def: unknown, sch: Rec) => ({ key, label: key.split(".")[1] as string, default: def, needsRestart: false, schema: sch });

const SCHEMA = {
  groups: [
    {
      name: "General",
      fields: [
        field("general.flag", false, { type: "boolean" }),
        field("general.num", 5, { type: "integer", minimum: 1, maximum: 10 }),
        field("general.mode", "a", { enum: ["a", "b", "c"] }),
        field("general.name", "", { type: "string" }),
        field("general.cmd", [], { type: "array", items: { type: "string" } }),
        field("general.items", [], { type: "array", items: { type: "string" } }),
        field("general.map", {}, { type: "object", additionalProperties: { type: "string" } }),
        field("general.recs", [], { type: "array", items: { type: "object", properties: { a: { type: "string" }, b: { type: "string" } } } }),
        field("general.custom", 1, { type: "number" }),
      ],
    },
  ],
};

let store: Rec;
let rejectWith: string | undefined;
let calls: { path: string; body: unknown }[];
let root: HTMLElement;
let stop: (() => void) | undefined;
let offs: (() => void)[] = [];

const merge = (base: Rec, patch: Rec): Rec => {
  const out: Rec = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    const prev = out[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && prev && typeof prev === "object" ? merge(prev as Rec, v as Rec) : v;
  }
  return out;
};

const patches = () => calls.filter((c) => c.path === "/api/config.patch").map((c) => (c.body as { patch: Rec }).patch);
const flush = () => new Promise((r) => setTimeout(r, 15));
const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }));

beforeAll(() => {
  stubBrowser("http://127.0.0.1:27610/");
});

beforeEach(async () => {
  store = {};
  rejectWith = undefined;
  calls = [];
  connection.set("open");
  configError.set(undefined);
  config.set({});
  schema.set(SCHEMA);
  const f = fakeFetch((call) => {
    if (call.path === "/api/config.get") return json(200, { config: store });
    if (call.path === "/api/config.approvals.get") return json(200, { unapproved: [] });
    if (call.path === "/api/config.patch") {
      if (rejectWith) return json(400, { kind: "invalid", code: "badRequest", message: rejectWith, detail: null, params: {} });
      store = merge(store, (call.body as { patch: Rec }).patch);
      return json(200, { config: store });
    }
    return json(404, {});
  });
  calls = f.calls;
  offs = [
    registerSettingsPage({ id: "general", title: "General" }),
    registerRowExtras({
      "general.cmd": { kind: "args" },
      "general.recs": { columns: [{ key: "a", label: "A" }, { key: "b", label: "B" }] },
      "general.custom": {
        kind: "custom",
        custom: (host, ctx) => {
          host.innerHTML = '<button type="button" id="cu">go</button>';
          host.querySelector("#cu")?.addEventListener("click", () => void ctx.save(7));
        },
      },
    }),
  ];
  root = document.createElement("div");
  document.body.appendChild(root);
  stop = mountSettings(root);
  await flush();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  for (const o of offs) o();
  root.remove();
  restoreFetch();
});

afterAll(() => {
  schema.set({ groups: [] });
});

test("a switch saves the nested patch at once", async () => {
  const box = q<HTMLInputElement>('[data-k="general.flag"]');
  box.checked = true;
  fire(box, "change");
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { flag: true } });
});

test("a number is clamped to its range", async () => {
  const n = q<HTMLInputElement>('[data-k="general.num"]');
  n.value = "99";
  fire(n, "change");
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { num: 10 } });
});

test("a select saves its choice", async () => {
  const s = q<HTMLSelectElement>('[data-k="general.mode"]');
  s.value = "b";
  fire(s, "change");
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { mode: "b" } });
});

test("text saves on blur and Escape reverts without saving", async () => {
  const t = q<HTMLInputElement>('[data-k="general.name"]');
  t.value = "hello";
  fire(t, "focusout");
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { name: "hello" } });
  await flush();
  const t2 = q<HTMLInputElement>('[data-k="general.name"]');
  t2.value = "other";
  t2.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(t2.value).toBe("hello");
  fire(t2, "focusout");
  await flush();
  expect(patches().length).toBe(1);
});

test("an argument list saves as an array", async () => {
  const t = q<HTMLInputElement>('[data-k="general.cmd"]');
  t.value = 'run "two words" x';
  t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { cmd: ["run", "two words", "x"] } });
});

test("a list draft saves with Save", async () => {
  q<HTMLButtonElement>('[data-act="dr-add"][data-arg="general.items"]').click();
  const input = q<HTMLInputElement>('[data-dr="general.items"]');
  input.value = "one";
  fire(input, "input");
  q<HTMLButtonElement>('[data-act="dr-save"][data-arg="general.items"]').click();
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { items: ["one"] } });
});

test("a map draft saves as an object", async () => {
  q<HTMLButtonElement>('[data-act="dr-add"][data-arg="general.map"]').click();
  const [k, v] = [...root.querySelectorAll<HTMLInputElement>('[data-dr="general.map"]')];
  (k as HTMLInputElement).value = "key";
  fire(k as HTMLInputElement, "input");
  (v as HTMLInputElement).value = "val";
  fire(v as HTMLInputElement, "input");
  q<HTMLButtonElement>('[data-act="dr-save"][data-arg="general.map"]').click();
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { map: { key: "val" } } });
});

test("a records draft saves its rows and Cancel drops the draft", async () => {
  q<HTMLButtonElement>('[data-act="dr-add"][data-arg="general.recs"]').click();
  const a = q<HTMLInputElement>('[data-dr="general.recs"][data-c="a"]');
  a.value = "x";
  fire(a, "input");
  q<HTMLButtonElement>('[data-act="dr-cancel"][data-arg="general.recs"]').click();
  expect(root.querySelectorAll('[data-dr="general.recs"]').length).toBe(0);
  q<HTMLButtonElement>('[data-act="dr-add"][data-arg="general.recs"]').click();
  const a2 = q<HTMLInputElement>('[data-dr="general.recs"][data-c="a"]');
  a2.value = "x";
  fire(a2, "input");
  q<HTMLButtonElement>('[data-act="dr-save"][data-arg="general.recs"]').click();
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { recs: [{ a: "x", b: "" }] } });
});

test("a custom row saves through its context", async () => {
  q<HTMLButtonElement>("#cu").click();
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { custom: 7 } });
});

test("reset writes the default back", async () => {
  store = { general: { mode: "c" } };
  config.set(store);
  fire(q('[data-k="general.mode"]'), "focusout");
  await flush();
  q<HTMLButtonElement>('[data-act="reset"][data-arg="general.mode"]').click();
  await waitFor(() => patches().length === 1);
  expect(patches()[0]).toEqual({ general: { mode: "a" } });
});

test("a rejected save shows the error and restores the stored value", async () => {
  rejectWith = "Nope.";
  const s = q<HTMLSelectElement>('[data-k="general.mode"]');
  s.value = "b";
  fire(s, "change");
  await waitFor(() => !!root.querySelector(".st-err"));
  expect(q(".st-err").textContent).toBe("Nope.");
  expect(q<HTMLSelectElement>('[data-k="general.mode"]').value).toBe("a");
});

test("search shows hits and the empty message", async () => {
  const input = q<HTMLInputElement>("#st-q");
  input.value = "flag";
  fire(input, "input");
  expect(root.querySelectorAll(".st-hit").length).toBe(1);
  input.value = "zzzz";
  fire(input, "input");
  expect(q("#st-nohit").textContent).toBe("No settings found.");
});

test("an unreadable config disables the controls", async () => {
  configError.set("bad json");
  await flush();
  expect(q<HTMLFieldSetElement>(".st-fs").hasAttribute("disabled")).toBe(true);
});
