import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { type EditorDeps, listEditors, openEditor, pickEditor, resetEditor } from "../src/editors-routes";
import { fsHolder } from "../src/holder";
import { createTickets } from "../src/tickets";
import { downloadHandler, downloadTicket, ticketRuntime, viewHandler, viewTicket } from "../src/tickets-routes";
import { code, fixture, type Fixture } from "./helpers";

let f: Fixture;
beforeEach(() => {
  f = fixture();
  fsHolder.set(f.fs);
});
afterEach(() => f.cleanup());

function editorDeps() {
  const m = createTestModuleContext();
  coreMigration1.up(m.db);
  const picked = new Set<string>();
  const launched: unknown[][] = [];
  const found: Record<string, string | null> = { vscode: "C:\\Code.exe", intellij: null };
  const deps: EditorDeps = {
    db: m.db,
    dialog: { takeOpened: (p) => picked.delete(p) },
    find: async (id) => found[id] ?? null,
    open: (...args) => void launched.push(args),
    platform: "linux",
  };
  return { deps, picked, launched, found };
}

test("editors list: detected path, custom override and a missing editor", async () => {
  const { deps } = editorDeps();
  expect(await listEditors(deps)).toEqual([
    { id: "vscode", name: "VS Code", path: "C:\\Code.exe", custom: false },
    { id: "intellij", name: "IntelliJ IDEA", path: null, custom: false },
  ]);
});

test("pick refuses a path the dialog did not hand out, then stores it; reset deletes the row", async () => {
  const { deps, picked } = editorDeps();
  expect(await code(pickEditor(deps, "intellij", "/opt/idea"))).toBe("notAPickedFile");
  expect(await code(pickEditor(deps, "intellij", 5))).toBe("notAPickedFile");
  picked.add("/opt/idea");
  const after = await pickEditor(deps, "intellij", "/opt/idea");
  expect(after[1]).toEqual({ id: "intellij", name: "IntelliJ IDEA", path: "/opt/idea", custom: true });
  expect(await code(pickEditor(deps, "intellij", "/opt/idea"))).toBe("notAPickedFile");
  picked.add("/opt/other");
  await pickEditor(deps, "intellij", "/opt/other");
  expect((await listEditors(deps))[1]!.path).toBe("/opt/other");
  const reset = await resetEditor(deps, "intellij");
  expect(reset[1]).toMatchObject({ path: null, custom: false });
  expect(await code(pickEditor(deps, "emacs", "/x"))).toBe("badEditor");
  expect(await code(resetEditor(deps, "emacs"))).toBe("badEditor");
});

test("pick wants an .exe on Windows", async () => {
  const { deps, picked } = editorDeps();
  picked.add("C:\\idea.cmd");
  expect(await code(pickEditor({ ...deps, platform: "win32" }, "intellij", "C:\\idea.cmd"))).toBe("editorNotExe");
});

test("open: folder is the root, a file only when it is a file, no editor is editorNotFound", async () => {
  const { deps, launched } = editorDeps();
  f.file("src/a.ts");
  await openEditor(deps, { editor: "vscode", root: f.root, path: "src/a.ts", line: 7 });
  await openEditor(deps, { editor: "vscode", root: f.root, path: "src", line: 7 });
  expect(launched).toEqual([
    ["vscode", "C:\\Code.exe", { folder: f.dir, file: join(f.dir, "src", "a.ts"), line: 7 }],
    ["vscode", "C:\\Code.exe", { folder: f.dir, file: undefined, line: undefined }],
  ]);
  expect(await code(openEditor(deps, { editor: "intellij", root: f.root }))).toBe("editorNotFound");
  expect(await code(openEditor(deps, { editor: "vscode", root: f.root, line: 0 }))).toBe("badRequest");
  expect(await code(openEditor(deps, { editor: "vscode", root: f.root, path: "nope" }))).toBe("fileNotFound");
});

test("a platform refusal reaches the client with its own code", async () => {
  const { deps } = editorDeps();
  const { PlatformError } = await import("@kedalion/platform/vault");
  const refusing = {
    ...deps,
    open: () => {
      throw new PlatformError("editorNotExe", "The editor program must be an existing .exe file.");
    },
  };
  expect(await code(openEditor(refusing, { editor: "vscode", root: f.root }))).toBe("editorNotExe");
});

test("a download ticket serves the file once as an attachment", async () => {
  f.file("my file.txt", "hello");
  const { ticket, name } = await downloadTicket(f.root, "my file.txt");
  expect(name).toBe("my file.txt");
  const url = new URL(`http://127.0.0.1/api/fs/download?t=${ticket}`);
  const res = await downloadHandler(new Request(url), url);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''my%20file.txt");
  expect(await res.text()).toBe("hello");
  const again = await downloadHandler(new Request(url), url);
  expect(again.status).toBe(403);
  expect((await again.json()).code).toBe("invalidTicket");
  f.file("d/x.txt");
  expect(await code(downloadTicket(f.root, "d"))).toBe("notAFile");
});

test("tickets expire: download after 60 s, view after 1 h, view max 50 live", () => {
  let now = 1_000;
  const t = createTickets(() => now);
  const d = t.issueDownload({ file: "/x", name: "x" });
  now += 60_001;
  expect(t.redeemDownload(d)).toBeUndefined();
  const d2 = t.issueDownload({ file: "/x", name: "x" });
  now += 59_000;
  expect(t.redeemDownload(d2)).toEqual({ file: "/x", name: "x" });
  expect(t.redeemDownload(d2)).toBeUndefined();

  const first = t.issueView({ root: "r", dir: [] });
  for (let i = 0; i < 50; i++) t.issueView({ root: "r", dir: [] });
  expect(t.liveViews()).toBe(50);
  expect(t.view(first)).toBeUndefined();
  const id = t.issueView({ root: "r", dir: ["a"] });
  now += 3_600_001;
  expect(t.view(id)).toBeUndefined();
});

test("a view ticket serves the page and its relative assets under the sandbox CSP", async () => {
  f.file("site/index.html", "<script src=app.js></script>");
  f.file("site/app.js", "1");
  f.file("site/img/a.png", "x");
  writeFileSync(join(f.dir, "secret.txt"), "root file");
  const { url } = await viewTicket(f.root, "site/index.html");
  expect(url).toMatch(/^\/api\/fs\/view\/[0-9a-f]{32}\/index\.html$/);
  const get = (path: string) => {
    const u = new URL(`http://127.0.0.1${path}`);
    return viewHandler(new Request(u), u);
  };
  const page = await get(url);
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
  expect(await page.text()).toContain("app.js");
  const js = await get(url.replace("index.html", "app.js"));
  expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect((await get(url.replace("index.html", "img/a.png"))).headers.get("content-type")).toBe("image/png");
  expect((await get(url.replace("index.html", "..%2Fsecret.txt"))).status).toBe(400);
  expect((await get(url.replace(/view\/[0-9a-f]+/, "view/deadbeef"))).status).toBe(403);
  expect((await get(url.replace("index.html", "missing.js"))).status).toBe(404);
  ticketRuntime.tickets = createTickets();
  const gone = await get(url);
  expect((await gone.json()).message).toBe("This preview expired. Open it again.");
});
