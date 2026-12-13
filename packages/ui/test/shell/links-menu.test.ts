import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { config } from "../../src/core/config";
import { go } from "../../src/core/router";
import { provide } from "../../src/core/services";
import { mountLinks } from "../../src/shell/links";
import { shellStrings as S } from "../../src/strings/shell";
import { useDom } from "../dom";
import { fakeFetch, json, restoreFetch, stubBrowser, waitFor, type Call } from "../core/fakes";

useDom();

let box: HTMLElement;
let off: () => void;
let calls: Call[];
let internal: string[];
let notices: string[];
let bars: Record<string, string | undefined>;
let copied: string[];
let openFails: boolean;

beforeAll(() => stubBrowser("http://127.0.0.1:27610/"));

beforeEach(() => {
  openFails = false;
  calls = fakeFetch(() => (openFails ? json(500, { error: "x" }) : json(200, { ok: true }))).calls;
  internal = [];
  notices = [];
  bars = {};
  copied = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void copied.push(t) }, configurable: true });
  provide("notify", { toast() {}, notice: (t) => void notices.push(t), errorBar: (k, t) => void (bars[k] = t) });
  config.set({ links: { openIn: "internal", scopes: { "panel:p": "external" } } });
  box = document.createElement("div");
  box.innerHTML = `<a id="ext" href="https://example.com/x">&lt;b&gt;x</a><a id="own" href="/same">s</a><a id="mail" href="mailto:a@b.c">m</a>
    <div data-link-scope="panel:p"><a id="scoped" href="https://example.com/y"><span>y</span></a></div>`;
  document.body.append(box);
  off = mountLinks({ internal: (u) => void internal.push(u) });
});

afterEach(() => {
  off();
  box.remove();
  restoreFetch();
});

const el = (id: string): HTMLElement => box.querySelector(`#${id}`) as HTMLElement;
const menus = (): NodeListOf<Element> => document.querySelectorAll(".sh-link-menu");
const items = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>(".sh-link-menu .nc-menu-item")];
const pick = (label: string): void => items().find((b) => b.textContent === label)!.click();

function context(target: Element): MouseEvent {
  const e = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 });
  target.dispatchEvent(e);
  return e as unknown as MouseEvent;
}

function key(target: Element, name: string, shiftKey = false): KeyboardEvent {
  const e = new window.KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(e as unknown as Event);
  return e as unknown as KeyboardEvent;
}

describe("link context menu", () => {
  test("opens on a routable link with the four entries and hides the panel's row menu", () => {
    let row = 0;
    box.addEventListener("contextmenu", () => void row++);
    expect(context(el("ext")).defaultPrevented).toBe(true);
    expect(row).toBe(0);
    expect(items().map((b) => b.textContent)).toEqual([S.linkOpen, S.linkOpenInternal, S.linkOpenExternal, S.linkCopy]);
    context(el("scoped").firstElementChild!);
    expect(menus().length).toBe(1);
  });

  test("other targets are left alone", () => {
    let row = 0;
    box.addEventListener("contextmenu", () => void row++);
    for (const t of [el("own"), el("mail"), box]) {
      expect(context(t).defaultPrevented).toBe(false);
      expect(key(t, "F10", true).defaultPrevented).toBe(false);
    }
    expect(row).toBe(3);
    expect(menus().length).toBe(0);
  });

  test("Open follows the scope of the link", async () => {
    context(el("ext"));
    pick(S.linkOpen);
    expect(internal).toEqual(["https://example.com/x"]);
    expect(menus().length).toBe(0);
    context(el("scoped"));
    pick(S.linkOpen);
    await waitFor(() => calls.length === 1);
    expect(calls[0]!.path).toBe("/api/link.openExternal");
    expect(calls[0]!.body).toEqual({ url: "https://example.com/y" });
  });

  test("the explicit entries ignore the scope; a failed launch is shown", async () => {
    context(el("scoped"));
    pick(S.linkOpenInternal);
    expect(internal).toEqual(["https://example.com/y"]);
    openFails = true;
    context(el("ext"));
    pick(S.linkOpenExternal);
    await waitFor(() => bars.link !== undefined);
    expect(bars.link).toBe(S.openExternalFailed);
    context(el("ext"));
    pick(S.linkCopy);
    await waitFor(() => notices.length === 1);
    expect(copied).toEqual(["https://example.com/x"]);
    expect(notices).toEqual([S.linkCopied]);
  });

  test("Shift+F10 and the menu key open it, Esc closes and returns the focus", () => {
    for (const [name, shift] of [["F10", true], ["ContextMenu", false]] as const) {
      el("ext").focus();
      expect(key(el("ext"), name, shift).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(items()[0]!);
      expect(context(items()[0]!).defaultPrevented).toBe(true);
      expect(menus().length).toBe(1);
      key(items()[0]!, "Escape");
      expect(menus().length).toBe(0);
      expect(document.activeElement).toBe(el("ext"));
    }
  });

  test("a click outside, a scroll and a route change close it", () => {
    for (const act of [() => box.click(), () => box.dispatchEvent(new window.Event("scroll") as unknown as Event), () => go("elsewhere")]) {
      context(el("ext"));
      act();
      expect(menus().length).toBe(0);
      expect(document.activeElement).toBe(el("ext"));
    }
  });

  test("dispose closes the menu and stops listening", () => {
    context(el("ext"));
    off();
    expect(menus().length).toBe(0);
    expect(context(el("ext")).defaultPrevented).toBe(false);
  });
});
