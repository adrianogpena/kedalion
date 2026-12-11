import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createKeyEngine, type KeyEventData } from "../../src/keys/engine";
import type { EffectiveBinding, KeyCommand } from "../../src/keys/bindings";
import { normalizeBinding } from "../../src/keys/chords";
import { useDom } from "../dom";

useDom();

let view = "explorer";
let modal = false;
let list: EffectiveBinding[] = [];
let ran: string[] = [];

function cmd(id: string, scope: string, keys: string[], extra: Partial<KeyCommand> = {}): void {
  const c: KeyCommand = { id, title: id, scope, keys, run: () => void ran.push(id), ...extra };
  list.push({
    id,
    title: id,
    scope,
    focus: c.focus,
    bindings: keys.map((k) => normalizeBinding(k)!.split(" ")),
    overridden: false,
    cmd: c,
  });
}

const engine = createKeyEngine({
  bindings: () => list,
  view: () => view,
  timeout: () => 30,
  modalOpen: () => modal,
});

type Ev = Partial<KeyEventData> & { key: string; code: string };
function press(e: Ev): { prevented: boolean } {
  const out = { prevented: false };
  engine.handle({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, preventDefault: () => (out.prevented = true), ...e });
  return out;
}
const ctrl = (key: string, code: string, target?: unknown): { prevented: boolean } => press({ key, code, ctrlKey: true, target });

beforeEach(() => {
  view = "explorer";
  modal = false;
  list = [];
  ran = [];
  engine.reset();
});
afterEach(() => engine.reset());

describe("resolution", () => {
  test("the current view wins over global", () => {
    cmd("g.t", "global", ["Ctrl+T"]);
    cmd("explorer.t", "explorer", ["Ctrl+T"]);
    expect(ctrl("t", "KeyT").prevented).toBe(true);
    expect(ran).toEqual(["explorer.t"]);
  });
  test("another view's command does not fire", () => {
    cmd("browser.t", "browser", ["Ctrl+T"]);
    expect(ctrl("t", "KeyT").prevented).toBe(false);
    expect(ran).toEqual([]);
  });
  test("a command whose when is false does not fire", () => {
    cmd("g.t", "global", ["Ctrl+T"], { when: () => false });
    ctrl("t", "KeyT");
    expect(ran).toEqual([]);
  });
  test("defaultPrevented events are ignored except the zoom keys", () => {
    cmd("g.p", "global", ["Ctrl+P"]);
    cmd("g.z", "global", ["Ctrl+="]);
    press({ key: "p", code: "KeyP", ctrlKey: true, defaultPrevented: true });
    press({ key: "=", code: "Equal", ctrlKey: true, defaultPrevented: true });
    expect(ran).toEqual(["g.z"]);
  });
  test("composition is ignored", () => {
    cmd("g.p", "global", ["Ctrl+P"]);
    press({ key: "p", code: "KeyP", ctrlKey: true, isComposing: true });
    expect(ran).toEqual([]);
  });
});

describe("targets", () => {
  test("typing in a field blocks a bare key but not a Ctrl chord", () => {
    cmd("g.b", "global", ["B"]);
    cmd("g.c", "global", ["Ctrl+C"]);
    const input = document.createElement("input");
    document.body.append(input);
    press({ key: "b", code: "KeyB", target: input });
    ctrl("c", "KeyC", input);
    expect(ran).toEqual(["g.c"]);
    press({ key: "b", code: "KeyB", target: document.body });
    expect(ran).toEqual(["g.c", "g.b"]);
    input.remove();
  });
  test("inInput overrides the default", () => {
    cmd("g.b", "global", ["B"], { inInput: true });
    cmd("g.c", "global", ["Ctrl+C"], { inInput: false });
    const input = document.createElement("textarea");
    press({ key: "b", code: "KeyB", target: input });
    ctrl("c", "KeyC", input);
    expect(ran).toEqual(["g.b"]);
  });
  test("a modal blocks unless inModal", () => {
    cmd("g.a", "global", ["Ctrl+A"]);
    cmd("g.p", "global", ["Ctrl+P"], { inModal: true });
    modal = true;
    ctrl("a", "KeyA");
    ctrl("p", "KeyP");
    expect(ran).toEqual(["g.p"]);
  });
  test("keys-own containers only allow listed ids", () => {
    cmd("g.a", "global", ["Ctrl+A"]);
    cmd("g.s", "global", ["Ctrl+S"]);
    const own = document.createElement("div");
    own.setAttribute("data-keys-own", "");
    own.setAttribute("data-keys-allow", "g.s");
    const inner = document.createElement("span");
    own.append(inner);
    ctrl("a", "KeyA", inner);
    ctrl("s", "KeyS", inner);
    expect(ran).toEqual(["g.s"]);
  });
  test("a focus scope needs the target inside it", () => {
    cmd("t.find", "explorer", ["Ctrl+F"], { focus: "terminal" });
    const scope = document.createElement("div");
    scope.setAttribute("data-focus-scope", "terminal");
    const inner = document.createElement("span");
    scope.append(inner);
    ctrl("f", "KeyF", document.body);
    expect(ran).toEqual([]);
    ctrl("f", "KeyF", inner);
    expect(ran).toEqual(["t.find"]);
  });
});

describe("sequences", () => {
  test("a two-chord binding runs on the second chord", () => {
    cmd("g.k", "global", ["Ctrl+K Ctrl+S"]);
    expect(ctrl("k", "KeyK").prevented).toBe(true);
    expect(ran).toEqual([]);
    ctrl("s", "KeyS");
    expect(ran).toEqual(["g.k"]);
  });
  test("a breaking key is swallowed and clears the sequence", () => {
    cmd("g.k", "global", ["Ctrl+K Ctrl+S"]);
    ctrl("k", "KeyK");
    expect(press({ key: "x", code: "KeyX" }).prevented).toBe(true);
    ctrl("s", "KeyS");
    expect(ran).toEqual([]);
  });
  test("the sequence expires after the timeout", async () => {
    cmd("g.k", "global", ["Ctrl+K Ctrl+S"]);
    ctrl("k", "KeyK");
    await new Promise((r) => setTimeout(r, 60));
    expect(ctrl("s", "KeyS").prevented).toBe(false);
    expect(ran).toEqual([]);
  });
  test("a continuation skips the in-input check", () => {
    cmd("g.k", "global", ["Ctrl+K S"]);
    const input = document.createElement("input");
    ctrl("k", "KeyK", input);
    press({ key: "s", code: "KeyS", target: input });
    expect(ran).toEqual(["g.k"]);
  });
  test("modifier-only keys do not break a sequence", () => {
    cmd("g.k", "global", ["Ctrl+K Ctrl+S"]);
    ctrl("k", "KeyK");
    press({ key: "Control", code: "ControlLeft", ctrlKey: true });
    ctrl("s", "KeyS");
    expect(ran).toEqual(["g.k"]);
  });
});
