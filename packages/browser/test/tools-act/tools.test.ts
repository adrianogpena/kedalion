import { afterEach, describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import { browserMigrations, createBrowserStores } from "../../src/ext/g1";
import { createActTools, setTargetStore } from "../../src/ext/g9";
import { setBrowserService } from "../../src/holder";
import { ctxOf, deps, rec } from "../tools-page/fake";
import { pagePair } from "./page-fake";

afterEach(() => {
  setBrowserService(undefined);
  setTargetStore(undefined);
});

const run = (name: string, args: Record<string, unknown>) => createActTools(deps()).find((x) => x.name === name)!.handler(ctxOf("L1"), args) as Promise<string>;

const cand = (i: number, text: string, tag = "button") => ({ i, tag, text, texts: [text], x: 1, y: 1 });
const base = () => ({ tabs: [rec({ id: "t1" })] });

describe("tool set", () => {
  test("has every acting tool, none read-only", () => {
    const tools = createActTools(deps());
    expect(tools.map((t) => t.name)).toEqual(["browser_click", "browser_type", "browser_fill", "browser_select", "browser_expand", "browser_target"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === false)).toBe(true);
  });
});

describe("browser_click", () => {
  test("head line and effect report", async () => {
    const network: any[] = [];
    const consoleLog: any[] = [];
    const tabs = [rec({ id: "t1" })];
    let texts = 0;
    const p = pagePair(
      (b) => {
        if (b.startsWith("kd.cands")) return [cand(0, "Save")];
        if (b.startsWith("kd.texts")) {
          if (++texts === 2) {
            network.push({ id: 1, method: "POST", url: "https://example.test/save", done: true });
            consoleLog.push({ id: 1, level: "error", text: "boom" }, { id: 2, level: "error", text: "boom" });
            return ["Menu", "Saved"];
          }
          tabs.push(rec({ id: "t2", url: "https://example.test/new" }));
          return ["Menu", "Spinner"];
        }
        if (b.startsWith("kd.focusInfo")) return 'input "Name" = "x"';
        return undefined;
      },
      { tabs, network, console: consoleLog },
    );
    const out = await run("browser_click", { text: "Save" });
    expect(out.split("\n")).toEqual([
      'Clicked e1 button "OK"',
      'Focus: input "Name" = "x"',
      'Appeared: "Saved"',
      'Disappeared: "Spinner"',
      "Requests started: 1",
      "Console errors (2): boom x2",
      "New tab t2: https://example.test/new",
    ]);
    expect(p.mouse()).toEqual(["mouseMoved:10,20", "mousePressed:10,20", "mouseReleased:10,20"]);
    expect(p.clipboard()).toBe(1);
  });

  test("x and y click without locating", async () => {
    const p = pagePair(undefined, base());
    const out = await run("browser_click", { x: 5, y: 6 });
    expect(out.split("\n")[0]).toBe("Clicked 5,6");
    expect(p.mouse()[1]).toBe("mousePressed:5,6");
  });

  test("nothing given", async () => {
    pagePair(undefined, base());
    await expect(run("browser_click", {})).rejects.toMatchObject({ code: "invalid_args", message: "Pass text, icon, row, ref, selector, target, or both x and y." });
  });

  test("grid cell click", async () => {
    const p = pagePair((b) => (b.startsWith("kd.cellOf") ? { ref: "e7" } : undefined), base());
    const out = await run("browser_click", { row: "Row 1", grid: "#g", col: "Name" });
    expect(out.split("\n")[0]).toBe('Clicked e7 button "OK"');
    expect(p.bodies).toContain('kd.cellOf("#g", "Row 1", "Name")');
  });

  test("a dialog ends the wait and is reported", async () => {
    const p = pagePair(undefined, base());
    p.setDialog({ kind: "confirm", message: "Sure?" });
    const out = await run("browser_click", { ref: "e1" });
    expect(out.split("\n").at(-1)).toBe('Dialog open: confirm "Sure?"');
    expect(p.notified).toEqual([{ tab: "t1", reason: "dialog" }]);
  });

  test("not actionable names the cover", async () => {
    pagePair((b) => (b.startsWith("kd.probe") ? { reason: 'covered by div "Loading"' } : undefined), base());
    await expect(run("browser_click", { ref: "e1", timeoutMs: 100 })).rejects.toMatchObject({
      code: "not_actionable",
      message: 'button "OK" is covered by div "Loading" (waited 100ms)',
    });
  });

  test("newTab rules", async () => {
    const p = pagePair((b) => (b.includes("closest('a[href]')") ? "https://example.test/x" : undefined), base());
    await expect(run("browser_click", { x: 1, y: 2, newTab: true })).rejects.toMatchObject({ message: "newTab needs text, ref, selector or target, not x/y." });
    expect(await run("browser_click", { ref: "e1", newTab: true })).toBe("Opened https://example.test/x in background tab t2 (pass tab=t2 to work in it)");
    expect(p.opened).toEqual([{ caller: "L1", url: "https://example.test/x", newTab: true }]);
    pagePair((b) => (b.includes("closest('a[href]')") ? null : undefined), base());
    await expect(run("browser_click", { ref: "e1", newTab: true })).rejects.toMatchObject({ code: "invalid_args", message: 'button "OK" is not a link; click it without newTab.' });
  });
});

describe("browser_type", () => {
  test("types into a ref and presses Enter", async () => {
    const p = pagePair(undefined, base());
    const out = await run("browser_type", { ref: "e1", text: "hello", submit: true });
    expect(out.split("\n")[0]).toBe('Typed into e1 button "OK" and pressed Enter');
    expect(p.session.calls.find((c) => c.method === "Input.insertText")?.params).toEqual({ text: "hello" });
    expect(p.session.calls.filter((c) => c.method === "Input.dispatchKeyEvent").map((c) => c.params.type)).toEqual(["keyDown", "keyUp"]);
    expect(p.bodies).toContain('kd.focus("e1", true)');
    expect(p.clipboard()).toBe(1);
  });

  test("a key alone goes to the focused element", async () => {
    const p = pagePair(undefined, base());
    const out = await run("browser_type", { key: "Tab" });
    expect(out.split("\n")[0]).toBe("Pressed Tab on the focused element");
    expect(p.session.calls.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("text then key", async () => {
    pagePair(undefined, base());
    expect((await run("browser_type", { ref: "e1", text: "a", key: "ArrowDown" })).split("\n")[0]).toBe('Typed into e1 button "OK" and pressed ArrowDown');
  });

  test("argument errors", async () => {
    pagePair(undefined, base());
    await expect(run("browser_type", {})).rejects.toMatchObject({ code: "invalid_args" });
    await expect(run("browser_type", { text: "x" })).rejects.toMatchObject({ code: "invalid_args", message: "Pass ref, selector, label, cell or target." });
    await expect(run("browser_type", { key: "Bogus" })).rejects.toMatchObject({ code: "invalid_args", message: expect.stringContaining('Unknown key "Bogus"') });
  });

  test("cell clicks the grid cell and types into the editor", async () => {
    const p = pagePair((b) => (b.startsWith("kd.cellOf") ? { ref: "e7" } : b.startsWith("kd.editor") ? { ref: "e9" } : undefined), base());
    const out = await run("browser_type", { cell: "Row 1", grid: "#g", text: "v" });
    expect(out.split("\n")[0]).toBe('Typed into e9 button "OK"');
    expect(p.bodies).toContain('kd.editor("e7")');
    expect(p.bodies).toContain('kd.focus("e9", true)');
  });

  test("no editor appeared", async () => {
    pagePair((b) => (b.startsWith("kd.cellOf") ? { ref: "e7" } : b.startsWith("kd.editor") ? { error: "No editor appeared" } : undefined), base());
    await expect(run("browser_type", { cell: "Row 1", grid: "#g", text: "v" })).rejects.toMatchObject({ code: "not_found", message: "No editor appeared" });
  });
});

describe("browser_fill", () => {
  test("reports the final value", async () => {
    pagePair((b) => (b.startsWith("kd.finishInput") ? "abc" : undefined), base());
    expect((await run("browser_fill", { ref: "e1", value: "abc" })).split("\n")[0]).toBe('Filled e1 button "OK"; value now "abc"');
  });
});

describe("browser_select", () => {
  test("native select", async () => {
    pagePair(
      (b) => (b.startsWith("kd.info") ? { tag: "select", desc: "select" } : b.startsWith("kd.selectNative") ? { value: "B" } : undefined),
      base(),
    );
    expect((await run("browser_select", { ref: "e1", option: "B" })).split("\n")[0]).toBe('Selected "B" in e1');
  });

  test("custom dropdown opens, picks and checks the value", async () => {
    let calls = 0;
    const p = pagePair(
      (b) => {
        if (b.startsWith("kd.info")) return { tag: "div", desc: 'div "Pick"' };
        if (b.startsWith("kd.cands")) return ++calls === 1 ? [] : [cand(5, "Option B", "div")];
        if (b.startsWith("kd.valueOf")) return "Option B";
        return undefined;
      },
      base(),
    );
    const out = await run("browser_select", { ref: "e1", option: "Option B" });
    expect(out.split("\n")[0]).toBe('Selected "Option B" in e1; value now "Option B"');
    expect(p.mouse().filter((m) => m.startsWith("mousePressed")).length).toBe(2);
  });

  test("custom dropdown that never shows the option", async () => {
    pagePair(
      (b) => (b.startsWith("kd.info") ? { tag: "div", desc: "d" } : b.startsWith("kd.cands") ? [] : b.includes("getBoundingClientRect") ? { x: 10, y: 10 } : undefined),
      base(),
    );
    await expect(run("browser_select", { ref: "e1", option: "Z" })).rejects.toMatchObject({
      code: "not_found",
      message: 'Option "Z" did not appear after opening e1',
    });
  });

  test("several non-exact options are ambiguous", async () => {
    let calls = 0;
    pagePair(
      (b) => {
        if (b.startsWith("kd.info")) return { tag: "div", desc: "d" };
        if (b.startsWith("kd.cands")) return ++calls === 1 ? [] : [cand(1, "Option A1", "div"), cand(2, "Option A2", "div")];
        return undefined;
      },
      base(),
    );
    await expect(run("browser_select", { ref: "e1", option: "Option A" })).rejects.toMatchObject({
      code: "ambiguous",
      message: 'Option "Option A" is ambiguous (2 contains matches); use the exact text:\ne2 div "Option A1"\ne3 div "Option A2"',
    });
  });
});

describe("browser_expand", () => {
  test("already expanded", async () => {
    pagePair((b) => (b.startsWith("kd.opener") ? { expanded: true } : undefined), base());
    expect((await run("browser_expand", { ref: "e1" })).split("\n")[0]).toBe("e1 is already expanded");
  });

  test("clicks the opener", async () => {
    const p = pagePair((b) => (b.startsWith("kd.opener") ? { ref: "e8" } : undefined), base());
    expect((await run("browser_expand", { ref: "e1" })).split("\n")[0]).toBe('Expanded e1 button "OK"');
    expect(p.bodies).toContain('kd.probe("e8")');
  });
});

describe("browser_target", () => {
  test("set, list, remove and use", async () => {
    const db = openDb(":memory:");
    for (const m of browserMigrations()) m.up(db);
    setTargetStore(createBrowserStores(db).targets, () => ["https://example.test"]);
    const p = pagePair((b) => (b.startsWith("kd.findSelector") ? { ref: "e3" } : undefined), base());
    expect(await run("browser_target", { action: "list" })).toBe("No saved targets.");
    await expect(run("browser_target", { action: "set", name: "ok" })).rejects.toMatchObject({ code: "invalid_args", message: "Pass text, selector or label." });
    expect(await run("browser_target", { action: "set", name: "ok", selector: "#ok" })).toBe('Saved ok for https://example.test: {"selector":"#ok"}');
    expect(await run("browser_target", { action: "list" })).toBe('https://example.test  ok: {"selector":"#ok"}');
    expect((await run("browser_click", { target: "ok" })).split("\n")[0]).toBe('Clicked e3 button "OK"');
    expect(p.bodies).toContain('kd.findSelector("#ok")');
    expect(await run("browser_target", { action: "remove", name: "ok" })).toBe("Removed ok (https://example.test)");
    expect(await run("browser_target", { action: "remove", name: "ok" })).toBe("No target ok for https://example.test");
  });

  test("set is refused on a site that is not allowed", async () => {
    const db = openDb(":memory:");
    for (const m of browserMigrations()) m.up(db);
    setTargetStore(createBrowserStores(db).targets);
    pagePair(() => undefined, base());
    await expect(run("browser_target", { action: "set", name: "ok", selector: "#ok" })).rejects.toMatchObject({ message: expect.stringContaining("Site knowledge is off") });
    expect(await run("browser_target", { action: "list" })).toBe("No saved targets.");
  });
});
