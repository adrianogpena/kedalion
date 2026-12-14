import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { baseName, FILE_CAP, joinPath, openFileDialog } from "../../src/overlays/filedialog";
import { useDom } from "../dom";
import { fakeFetch, json, restoreFetch, stubBrowser, waitFor, type Call } from "../core/fakes";

useDom();

type Ent = { name: string; kind: "dir" | "file"; hidden?: boolean };

let root: HTMLElement;
let calls: Call[];
let entries: Ent[];
let truncated: boolean;
let stats: Record<string, { exists: boolean; kind?: string }>;
let listError: boolean;
let askReplace: { ok: boolean };
let asked: string[];

beforeAll(() => stubBrowser("http://127.0.0.1:27610/"));

beforeEach(() => {
  entries = [
    { name: "b.txt", kind: "file" },
    { name: "docs", kind: "dir" },
    { name: ".hid", kind: "dir", hidden: true },
  ];
  truncated = false;
  stats = {};
  listError = false;
  askReplace = { ok: true };
  asked = [];
  const f = fakeFetch((c) => {
    const body = c.body as Record<string, string>;
    if (c.path === "/api/dialog.places") return json(200, { start: "/home/u", places: ["/home/u/Documents"], drives: ["/"], recents: [] });
    if (c.path === "/api/dialog.list") {
      if (listError) return json(404, { kind: "notfound", code: "notFound", message: "Not found.", detail: null, params: {} });
      return json(200, { path: body.path, parent: body.path === "/" ? null : "/", entries, truncated });
    }
    if (c.path === "/api/dialog.stat") return json(200, stats[body.path!] ?? { exists: false });
    if (c.path === "/api/dialog.mkdir") return json(200, { path: `${body.parent}/${body.name}` });
    if (c.path === "/api/dialog.commit") return json(200, { ok: true });
    return json(404, {});
  });
  calls = f.calls;
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  root.remove();
  restoreFetch();
});

const confirm = async (o: { message: string }) => {
  asked.push(o.message);
  return askReplace;
};
const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
const rows = () => [...root.querySelectorAll(".ov-files-row")].map((r) => (r as HTMLElement).dataset.name);
const commits = () => calls.filter((c) => c.path === "/api/dialog.commit").map((c) => c.body);
const loaded = () => waitFor(() => rows().length > 0 || root.querySelector(".ov-files-note")!.textContent !== "");
const submit = () => q<HTMLFormElement>("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

test("helpers join and name paths for both separators", () => {
  expect(joinPath("/a", "b")).toBe("/a/b");
  expect(joinPath("C:\\a\\", "b")).toBe("C:\\a\\b");
  expect(baseName("C:\\a\\b")).toBe("b");
});

test("lists folders first, marks hidden entries, and sends the purpose", async () => {
  void openFileDialog(root, { mode: "open", purpose: "p" }, confirm);
  await loaded();
  expect(rows()).toEqual([".hid", "docs", "b.txt"]);
  expect(q('[data-name=".hid"]').dataset.hidden).toBeDefined();
  expect(calls.find((c) => c.path === "/api/dialog.places")!.body).toEqual({ purpose: "p" });
});

test("shows the empty text and the 5000 cap text", async () => {
  entries = [];
  void openFileDialog(root, { mode: "open" }, confirm);
  await loaded();
  expect(q(".ov-files-note").textContent).toBe("This folder is empty.");
  root.querySelector("dialog")!.remove();
  entries = [{ name: "x", kind: "file" }];
  truncated = true;
  void openFileDialog(root, { mode: "open" }, confirm);
  await waitFor(() => root.querySelector(".ov-files-note")?.textContent === "Only the first 5000 entries are shown.");
  expect(FILE_CAP).toBe(5000);
});

test("caps the rows at 5000 entries", async () => {
  entries = Array.from({ length: 5200 }, (_, i) => ({ name: `f${i}`, kind: "file" as const }));
  void openFileDialog(root, { mode: "open" }, confirm);
  await loaded();
  expect(rows().length).toBe(5000);
  expect(q(".ov-files-note").textContent).toBe("Only the first 5000 entries are shown.");
});

test("a failed listing shows inline and keeps the previous listing", async () => {
  void openFileDialog(root, { mode: "open" }, confirm);
  await loaded();
  listError = true;
  q<HTMLInputElement>('[data-role="path"]').value = "/nope";
  q<HTMLInputElement>('[data-role="path"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await waitFor(() => q(".nc-field-error").textContent === "Not found.");
  expect(rows().length).toBe(3);
});

test("open mode picks the selected file and commits it", async () => {
  const p = openFileDialog(root, { mode: "open", purpose: "p" }, confirm);
  await loaded();
  q('[data-name="b.txt"]').click();
  submit();
  expect(await p).toBe("/home/u/b.txt");
  expect(commits()).toEqual([{ mode: "open", path: "/home/u/b.txt", purpose: "p" }]);
  expect(root.querySelector("dialog")).toBeNull();
});

test("folder mode lists folders only and an empty name picks the shown folder", async () => {
  const p = openFileDialog(root, { mode: "folder" }, confirm);
  await loaded();
  expect(rows()).toEqual([".hid", "docs"]);
  submit();
  expect(await p).toBe("/home/u");
  expect(commits()).toEqual([{ mode: "folder", path: "/home/u" }]);
});

test("folder mode picks the selected folder", async () => {
  const p = openFileDialog(root, { mode: "folder" }, confirm);
  await loaded();
  q('[data-name="docs"]').click();
  submit();
  expect(await p).toBe("/home/u/docs");
});

test("save mode asks before replacing and stops when declined", async () => {
  stats["/home/u/b.txt"] = { exists: true, kind: "file" };
  askReplace = { ok: false };
  let result: string | undefined | null = null;
  void openFileDialog(root, { mode: "save" }, confirm).then((r) => {
    result = r;
  });
  await loaded();
  q<HTMLInputElement>('[data-role="name"]').value = "b.txt";
  submit();
  await waitFor(() => asked.length === 1);
  expect(asked[0]).toContain("b.txt");
  await new Promise((r) => setTimeout(r, 10));
  expect(result).toBeNull();
  expect(commits()).toEqual([]);
});

test("save mode commits a replace once confirmed and a new name without asking", async () => {
  stats["/home/u/b.txt"] = { exists: true, kind: "file" };
  const p = openFileDialog(root, { mode: "save" }, confirm);
  await loaded();
  q<HTMLInputElement>('[data-role="name"]').value = "b.txt";
  submit();
  expect(await p).toBe("/home/u/b.txt");
  expect(asked.length).toBe(1);

  root.replaceChildren();
  asked = [];
  const p2 = openFileDialog(root, { mode: "save" }, confirm);
  await loaded();
  q<HTMLInputElement>('[data-role="name"]').value = "new.txt";
  submit();
  expect(await p2).toBe("/home/u/new.txt");
  expect(asked).toEqual([]);
});

test("open mode filters files, keeps folders and offers the filter choice", async () => {
  entries = [...entries, { name: "a.HAR", kind: "file" }];
  const filters = [{ label: "HAR", extensions: ["har"] }, { label: "All files", extensions: [] }];
  void openFileDialog(root, { mode: "open", filters }, confirm);
  await loaded();
  expect(rows()).toEqual([".hid", "docs", "a.HAR"]);
  const select = q<HTMLSelectElement>('[data-role="filter"]');
  select.value = "1";
  select.dispatchEvent(new Event("change"));
  expect(rows()).toEqual([".hid", "docs", "a.HAR", "b.txt"]);
});

test("save mode fills the default name and adds the missing extension", async () => {
  stats["/home/u/out.har"] = { exists: true, kind: "file" };
  const filters = [{ label: "HAR", extensions: ["har"] }];
  const p = openFileDialog(root, { mode: "save", name: "out", filters }, confirm);
  await loaded();
  expect(q<HTMLInputElement>('[data-role="name"]').value).toBe("out");
  expect(root.querySelector('[data-role="filter"]')).toBeNull();
  submit();
  expect(await p).toBe("/home/u/out.har");
  expect(asked[0]).toContain("out.har");
});

test("save mode selects the base name of the default name", async () => {
  void openFileDialog(root, { mode: "save", name: "req.json" }, confirm);
  const input = () => q<HTMLInputElement>('[data-role="name"]');
  await loaded();
  await waitFor(() => input().selectionEnd === 3);
  expect(input().selectionStart).toBe(0);
});

test("Esc resolves undefined and commits nothing", async () => {
  const p = openFileDialog(root, { mode: "open" }, confirm);
  await loaded();
  q("dialog").dispatchEvent(new Event("cancel", { bubbles: true, cancelable: true }));
  expect(await p).toBeUndefined();
  expect(commits()).toEqual([]);
});

test("new folder calls mkdir and enters it", async () => {
  void openFileDialog(root, { mode: "open" }, confirm);
  await loaded();
  q('[data-act="mkdir"]').click();
  q<HTMLInputElement>('[data-role="mkname"]').value = "fresh";
  q('[data-act="mkgo"]').click();
  await waitFor(() => q<HTMLInputElement>('[data-role="path"]').value === "/home/u/fresh");
  expect(calls.find((c) => c.path === "/api/dialog.mkdir")!.body).toEqual({ parent: "/home/u", name: "fresh" });
});
