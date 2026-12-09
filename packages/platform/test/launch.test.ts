import { expect, test } from "bun:test";
import { editors, openInEditor } from "../src/editors";
import { externalBrowserArgv, findCdpBrowser, openExternal, resolveBrowser } from "../src/browser-launch";
import { createNotifier } from "../src/notifier";
import { isOpenable, openWithDefault, revealInFolder } from "../src/open";
import { createProtocol, headlessOpenCommand } from "../src/protocol";
import { createToaster, toastXml, type ToastProcess } from "../src/win/toast";

const winEnv = { "ProgramFiles(x86)": "C:\\PF86", ProgramFiles: "C:\\PF", LOCALAPPDATA: "C:\\Local" };
const fsOf = (...paths: string[]) => (p: string) => paths.includes(p);

test("open refuses types outside the allowlist and quotes Windows paths verbatim", () => {
  expect(isOpenable("a.TXT")).toBe(true);
  expect(isOpenable("a.svg")).toBe(false);
  expect(isOpenable("run.cmd")).toBe(false);
  const calls: [string[], boolean | undefined][] = [];
  const launch = (argv: string[], verbatim?: boolean) => void calls.push([argv, verbatim]);
  expect(() => openWithDefault("C:\\x\\a.html", { launch, platform: "win32" })).toThrow("This file type is not opened from the app.");
  openWithDefault("C:\\x\\a,b.txt", { launch, platform: "win32" });
  revealInFolder("C:\\x\\a.txt", { launch, platform: "win32" });
  openWithDefault("/x/a.txt", { launch, platform: "darwin" });
  expect(calls).toEqual([
    [["explorer.exe", '"C:\\x\\a,b.txt"'], true],
    [["explorer.exe", '/select,"C:\\x\\a.txt"'], true],
    [["open", "/x/a.txt"], false],
  ]);
});

test("browser lookup with a fake filesystem", () => {
  const edge = "C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe";
  const chrome = "C:\\Local\\Google\\Chrome\\Application\\chrome.exe";
  const base = { platform: "win32" as const, env: winEnv };
  expect(resolveBrowser("edge", { ...base, exists: fsOf(edge) })).toBe(edge);
  expect(resolveBrowser("chrome", { ...base, exists: fsOf(edge) })).toBeNull();
  expect(resolveBrowser("C:\\b\\my.exe", { ...base, exists: fsOf("C:\\b\\my.exe") })).toBeNull();
  expect(resolveBrowser("C:\\b\\my.exe", { ...base, exists: fsOf("C:\\b\\my.exe"), approved: () => true })).toBe("C:\\b\\my.exe");
  expect(resolveBrowser("C:\\b\\my.cmd", { ...base, exists: () => true, approved: () => true })).toBeNull();
  expect(findCdpBrowser(undefined, { ...base, exists: fsOf(chrome, edge) })).toEqual({ exe: edge, argvBase: [edge] });
  expect(findCdpBrowser(undefined, { ...base, exists: fsOf(chrome) })?.exe).toBe(chrome);
  expect(findCdpBrowser(undefined, { ...base, exists: () => false })).toBeNull();
  expect(findCdpBrowser(undefined, { platform: "linux", which: (c) => (c === "chromium" ? "/usr/bin/chromium" : null) })?.exe).toBe("/usr/bin/chromium");
});

test("external browser: system default fallback, http(s) only", () => {
  const base = { platform: "win32" as const, env: winEnv, exists: () => false };
  expect(externalBrowserArgv("https://a.test/", "", base)).toEqual(["rundll32", "url.dll,FileProtocolHandler", "https://a.test/"]);
  expect(externalBrowserArgv("https://a.test/", "firefox", base)[0]).toBe("rundll32");
  const ff = "C:\\PF\\Mozilla Firefox\\firefox.exe";
  expect(externalBrowserArgv("http://a.test/", "firefox", { ...base, exists: fsOf(ff) })).toEqual([ff, "http://a.test/"]);
  expect(externalBrowserArgv("http://a.test/", undefined, { platform: "darwin" })).toEqual(["open", "http://a.test/"]);
  expect(() => externalBrowserArgv("file:///c:/x", "", base)).toThrow("Only http and https");
  expect(() => openExternal("javascript:alert(1)", "", base)).toThrow();
});

test("editors: override wins, detection, launch refuses a non-exe", async () => {
  const deps = {
    platform: "win32" as const,
    env: { LOCALAPPDATA: "C:\\Local", ProgramFiles: "C:\\PF" },
    which: () => null,
    exists: fsOf("C:\\Local\\Programs\\Microsoft VS Code\\Code.exe"),
    readText: async () => null,
    listDir: async () => [],
  };
  expect(await editors.detect({ intellij: "D:\\idea64.exe" }, deps)).toEqual({
    vscode: "C:\\Local\\Programs\\Microsoft VS Code\\Code.exe",
    intellij: "D:\\idea64.exe",
  });
  expect(editors.argv("vscode", "c.exe", { folder: "F", file: "F\\a.ts", line: 4 })).toEqual(["c.exe", "F", "-g", "F\\a.ts:4"]);
  expect(editors.argv("intellij", "i.exe", { folder: "F", file: "F\\a.ts" })).toEqual(["i.exe", "--line", "1", "F\\a.ts"]);
  const launched: string[][] = [];
  const odeps = { platform: "win32" as const, exists: () => true, launch: (a: string[]) => void launched.push(a) };
  expect(() => openInEditor("vscode", "C:\\x\\code.cmd", { folder: "F" }, odeps)).toThrow("The editor program must be an existing .exe file.");
  openInEditor("vscode", "C:\\x\\Code.exe", { folder: "F" }, odeps);
  expect(launched).toEqual([["C:\\x\\Code.exe", "F"]]);
});

test("toast xml escapes values and omits an empty body", () => {
  const xml = toastXml({ title: 'A<&>"', body: "", launch: "kedalion://focus", icon: "C:\\a b\\i.png" });
  expect(xml).toBe(
    '<toast activationType="protocol" launch="kedalion://focus"><visual><binding template="ToastGeneric">' +
      '<image placement="appLogoOverride" src="file:///C:/a%20b/i.png"/><text>A&lt;&amp;&gt;&quot;</text></binding></visual></toast>',
  );
});

function fakeHost() {
  const lines: string[] = [];
  let exit!: (code: number) => void;
  const proc: ToastProcess = {
    pid: 1,
    write: (l) => void lines.push(l),
    end: () => exit(0),
    stderr: new ReadableStream({ start: (c) => void c.close() }),
    exited: new Promise<number>((r) => (exit = r)),
  };
  return { proc, lines, die: (code: number) => exit(code) };
}

test("toaster restarts after a death and stops after 3 deaths in 60 s", async () => {
  const hosts: ReturnType<typeof fakeHost>[] = [];
  const errors: string[] = [];
  const toaster = createToaster({ spawn: () => (hosts.push(fakeHost()), hosts.at(-1)!.proc), onError: (m) => errors.push(m), now: () => 1000 });
  const toast = { title: "t", body: "b", launch: "" };
  toaster.show(toast);
  expect(hosts.length).toBe(1);
  expect(JSON.parse(hosts[0]!.lines[0]!).xml).toContain("<text>t</text>");
  for (let i = 0; i < 3; i++) {
    hosts[i]!.die(1);
    await Bun.sleep(20);
    toaster.show(toast);
  }
  expect(toaster.stopped()).toBe(true);
  expect(hosts.length).toBe(3);
  expect(errors).toContain("host exited with code 1");
  expect(await toaster.close()).toBeNull();
});

test("toaster close ends stdin", async () => {
  const host = fakeHost();
  const toaster = createToaster({ spawn: () => host.proc });
  toaster.show({ title: "t", body: "", launch: "" });
  expect(await toaster.close()).toBe(0);
});

test("notifier logs newest first, mutes only agents entries unless forced, launch wins", () => {
  const shown: { title: string; launch: string }[] = [];
  const toaster = { show: (t: { title: string; launch: string }) => void shown.push(t), stopped: () => false, close: async () => null };
  let dnd = true;
  const n = createNotifier({ toaster, doNotDisturb: () => dnd, max: 2, now: () => 5 });
  const a = n.notify("agents", { body: "x" });
  n.notify("dashboard", { body: "y", url: "https://u/", launch: "kedalion://focus" });
  n.notify("agents", { body: "z", force: true, title: "T", path: "C:\\a b.txt" });
  expect(a.muted).toBe(true);
  expect(shown).toEqual([
    { title: "Kedalion", body: "y", launch: "kedalion://focus", icon: undefined },
    { title: "T", body: "z", launch: "file:///C:/a%20b.txt", icon: undefined },
  ] as never);
  expect(n.log().map((e) => e.body)).toEqual(["z", "y"]);
  dnd = false;
});

test.skipIf(process.platform !== "win32")("protocol registers, reads back and removes a scratch scheme", async () => {
  const p = createProtocol({
    scheme: "kedalion-spike",
    name: "Kedalion Spike",
    command: headlessOpenCommand("C:\\Windows\\System32\\conhost.exe", "C:\\bun.exe", "C:\\entry.ts"),
  });
  try {
    await p.register();
    expect(await p.registered()).toBe('"C:\\Windows\\System32\\conhost.exe" --headless "C:\\bun.exe" "C:\\entry.ts" --open-url "%1"');
  } finally {
    await p.unregister();
  }
  expect(await p.registered()).toBeNull();
  await p.unregister();
});
