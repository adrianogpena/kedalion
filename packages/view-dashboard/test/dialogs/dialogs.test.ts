import { afterEach, beforeAll, expect, test } from "bun:test";
import type { PanelKind } from "@kedalion/contract/dashboard";
import { provide } from "../../../ui/src/core/services";
import { fakeFetch, json, restoreFetch, stubBrowser, waitFor } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import { addPanel, dialogs } from "../../src/ext/g4";
import { validateField } from "../../src/dialogs/form";
import { registerSide } from "../../src/registry";
import type { SideHostExt } from "../../src/dialogs/side-host";

useDom();

let folderAnswer: string | undefined;
let confirmAnswer = true;

beforeAll(() => {
  stubBrowser("http://127.0.0.1:27610/");
  provide("ask", {
    confirm: async () => ({ ok: confirmAnswer }),
    file: async () => folderAnswer,
  });
  provide("notify", { toast() {}, notice() {}, errorBar() {} });
});
afterEach(() => {
  restoreFetch();
  document.body.replaceChildren();
});

const kind: PanelKind = {
  id: "weather",
  category: "feeds",
  size: { w: 5, h: 12, minW: 2, minH: 5 },
  fields: [
    { key: "name", type: "string", default: "", maxLength: 5 },
    { key: "address", type: "string", default: "", format: "http-url" },
    { key: "pattern", type: "string", default: "", format: "regex" },
    { key: "notes", type: "text", default: "" },
    { key: "on", type: "boolean", default: false },
    { key: "layout", type: "enum", default: "a", values: ["a", "b"] },
    { key: "days", type: "number", default: 3, min: 1, max: 7, integer: true },
    { key: "show", type: "list", default: ["x"], values: ["x", "y", "z"] },
    { key: "lines", type: "list", default: [] },
    { key: "start", type: "date", default: "" },
    { key: "dir", type: "folder", default: "" },
    { key: "tags", type: "labels", default: [], options: "github-labels" },
    { key: "repo", type: "string", default: "", options: "github-repos" },
    { key: "apiKey", type: "string", default: "", secret: true },
    { key: "hid", type: "string", default: "h", hidden: true },
  ],
};
const item = { id: "weather-1", kind: "weather", x: 0, y: 0, w: 5, h: 12, config: { hid: "keep" } };

const q = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const fire = (el: Element, type: string): void => void el.dispatchEvent(new Event(type, { bubbles: true }));
const setVal = (sel: string, v: string, type = "change"): void => {
  const el = q<HTMLInputElement>(sel);
  el.value = v;
  fire(el, type);
};

function optionsFake(extra?: (c: { path: string; body: unknown }) => Response | undefined) {
  return fakeFetch((c) => {
    const x = extra?.(c);
    if (x) return x;
    if (c.path.endsWith("dashboard.options")) {
      const id = (c.body as { id: string }).id;
      return json(200, { options: id === "github-labels" ? [{ value: "bug", label: "bug" }, { value: "ui", label: "ui" }] : [{ value: "o/r", label: "o/r" }] });
    }
    if (c.path.endsWith("dashboard.presets.get")) return json(200, []);
    return json(404, {});
  });
}

test("validateField covers each type", () => {
  const f = (o: object) => ({ key: "k", default: "", ...o }) as never;
  expect(validateField(f({ type: "string", maxLength: 2 }), "abc")).not.toBe("");
  expect(validateField(f({ type: "string", format: "http-url" }), "ftp://x")).not.toBe("");
  expect(validateField(f({ type: "string", format: "http-url" }), "https://x")).toBe("");
  expect(validateField(f({ type: "string", format: "regex" }), "(")).not.toBe("");
  expect(validateField(f({ type: "number", min: 1, max: 3, integer: true }), 2.5)).not.toBe("");
  expect(validateField(f({ type: "number", min: 1, max: 3 }), 9)).not.toBe("");
  expect(validateField(f({ type: "enum", values: ["a"] }), "b")).not.toBe("");
  expect(validateField(f({ type: "date" }), "2026-1-1")).not.toBe("");
  expect(validateField(f({ type: "date" }), "2026-01-01")).toBe("");
  expect(validateField(f({ type: "labels" }), Array(21).fill("a"))).not.toBe("");
});

test("configure renders every field type, validates, and resolves the config", async () => {
  optionsFake();
  folderAnswer = "C:/work";
  const p = dialogs.configure(item, kind, "default");
  await waitFor(() => document.querySelector("dialog") !== null);
  for (const key of ["name", "address", "pattern", "notes", "on", "layout", "days", "lines", "start", "dir", "apiKey"]) {
    expect(document.querySelector(`[data-cfg="${key}"]`)).not.toBeNull();
  }
  expect(document.querySelectorAll('[data-cfg-multi="show"]').length).toBe(3);
  expect(document.querySelector('[data-cfg="hid"]')).toBeNull();

  setVal('[data-cfg="name"]', "toolong", "input");
  expect(q('[data-f="name"] [data-ferr]').textContent).not.toBe("");
  setVal('[data-cfg="address"]', "nope", "input");
  expect(q('[data-f="address"] [data-ferr]').textContent).not.toBe("");
  setVal('[data-cfg="days"]', "9", "input");
  expect(q('[data-f="days"] [data-ferr]').textContent).not.toBe("");
  q('[data-act="save"]').click();
  expect(document.querySelector("dialog")).not.toBeNull();

  setVal('[data-cfg="name"]', "ok");
  setVal('[data-cfg="address"]', "https://a.test");
  setVal('[data-cfg="days"]', "4");
  setVal('[data-cfg="layout"]', "b");
  setVal('[data-cfg="start"]', "2026-12-01");
  setVal('[data-cfg="lines"]', "one\n two \n");
  const on = q<HTMLInputElement>('[data-cfg="on"]');
  on.checked = true;
  fire(on, "change");
  const y = q<HTMLInputElement>('[data-cfg-multi="show"][value="y"]');
  y.checked = true;
  fire(y, "change");
  q('[data-folder="dir"]').click();
  await waitFor(() => q<HTMLInputElement>('[data-cfg="dir"]').value === "C:/work");
  await waitFor(() => document.querySelectorAll('[data-lbl-add] option').length > 1);
  setVal("[data-lbl-add]", "bug");
  q('[data-act="save"]').click();
  const out = await p;
  expect(out).toMatchObject({ name: "ok", address: "https://a.test", days: 4, layout: "b", start: "2026-12-01", lines: ["one", "two"], on: true, show: ["x", "y"], dir: "C:/work", tags: ["bug"], hid: "keep" });
  expect(document.querySelector("dialog")).toBeNull();
});

test("configure loads option pickers and cancel resolves undefined", async () => {
  const f = optionsFake();
  const p = dialogs.configure(item, kind, "default");
  await waitFor(() => document.querySelectorAll("#cf-repo-dl option").length === 1);
  expect(f.calls.filter((c) => c.path.endsWith("dashboard.options")).map((c) => (c.body as { id: string }).id).sort()).toEqual(["github-labels", "github-repos"]);
  q('[data-act="cancel"]').click();
  expect(await p).toBeUndefined();
});

test("secret entry calls the secret route once and keeps the reference", async () => {
  const f = optionsFake((c) => (c.path.endsWith("dashboard.layouts.secret") ? json(200, { $vault: "dashboardPanels:default:weather-1:apiKey" }) : undefined));
  const p = dialogs.configure(item, kind, "default");
  await waitFor(() => document.querySelector("dialog") !== null);
  setVal('[data-cfg="apiKey"]', "s3cret");
  await waitFor(() => q('[data-secret-rm="apiKey"]').hidden === false);
  const calls = f.calls.filter((c) => c.path.endsWith("dashboard.layouts.secret"));
  expect(calls.length).toBe(1);
  expect(calls[0]!.body).toEqual({ layoutId: "default", itemId: "weather-1", key: "apiKey", value: "s3cret" });
  expect(q<HTMLInputElement>('[data-cfg="apiKey"]').value).toBe("");
  q('[data-act="save"]').click();
  expect(((await p) as { apiKey: unknown }).apiKey).toEqual({ $vault: "dashboardPanels:default:weather-1:apiKey" });
});

const kinds: PanelKind[] = [
  kind,
  { id: "system", category: "misc", size: { w: 10, h: 8, minW: 2, minH: 4 }, fields: [], allowMultiple: false },
  { id: "links", category: "misc", size: { w: 8, h: 10, minW: 2, minH: 4 }, fields: [] },
];

test("addPanel lists the catalog, disables single-instance kinds present, resolves the chosen kind", async () => {
  optionsFake();
  const p = addPanel(kinds, new Set(["system"]));
  await waitFor(() => document.querySelector("dialog") !== null);
  expect(document.querySelectorAll("[data-kind]").length).toBe(1);
  q('[data-cat="misc"]').click();
  expect(q<HTMLButtonElement>('[data-kind="system"]').disabled).toBe(true);
  q('[data-kind="links"]').click();
  expect((await p)?.kind.id).toBe("links");
});

test("addPanel presets: add, rename, delete", async () => {
  let stored = [{ id: "preset-1", name: "Mine", kind: "weather", config: { days: 2 }, w: 5, h: 12 }];
  const f = optionsFake((c) => {
    if (c.path.endsWith("dashboard.presets.get")) return json(200, stored);
    if (c.path.endsWith("dashboard.presets.save")) {
      stored = (c.body as { presets: typeof stored }).presets;
      return json(200, stored);
    }
    return undefined;
  });
  const p = dialogs.addPanel(kinds);
  await waitFor(() => document.querySelector("dialog") !== null);
  q('[data-cat="presets"]').click();
  await waitFor(() => document.querySelector("[data-preset]") !== null);
  q('[data-prename="preset-1"]').click();
  const input = q<HTMLInputElement>('[data-rename="preset-1"]');
  input.value = "Renamed";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitFor(() => stored[0]!.name === "Renamed");
  await waitFor(() => document.querySelector('[data-pdel="preset-1"]') !== null);
  q('[data-pdel="preset-1"]').click();
  await waitFor(() => stored.length === 0);
  expect(f.calls.filter((c) => c.path.endsWith("dashboard.presets.save")).length).toBe(2);
  q('[data-act="close"]').click();
  expect(await p).toBeUndefined();

  stored = [{ id: "preset-2", name: "Two", kind: "weather", config: { days: 2 }, w: 5, h: 12 }];
  const p2 = dialogs.addPanel(kinds);
  await waitFor(() => document.querySelector("dialog") !== null);
  q('[data-cat="presets"]').click();
  await waitFor(() => document.querySelector("[data-padd]") !== null);
  q('[data-padd="preset-2"]').click();
  expect(await p2).toMatchObject({ presetId: "preset-2", config: { days: 2 } });
});

test("side host opens a registered renderer, closes on Esc, ignores unknown types", async () => {
  fakeFetch(() => json(200, { value: null }));
  let destroyed = 0;
  registerSide({
    type: "pr",
    mount(el, arg, ctx) {
      el.textContent = `pr:${JSON.stringify(arg)}`;
      ctx.setTitle("PR #1");
      return { destroy: () => void destroyed++ };
    },
  });
  const el = document.createElement("div");
  document.body.append(el);
  const host = dialogs.mountSideHost(el) as SideHostExt;
  const ctx = { config: {}, act: async () => undefined };
  host.open("nope", {}, ctx);
  expect(host.isOpen()).toBe(false);
  host.open("pr", { id: 1 }, ctx);
  expect(host.isOpen()).toBe(true);
  expect(el.querySelector(".nc-host-side-body")!.textContent).toBe('pr:{"id":1}');
  expect(el.querySelector("h3")!.textContent).toBe("PR #1");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(host.isOpen()).toBe(false);
  expect(destroyed).toBe(1);
  host.toggle();
  expect(host.isOpen()).toBe(true);
  host.destroy();
  expect(el.querySelector(".nc-host-side")).toBeNull();
});
