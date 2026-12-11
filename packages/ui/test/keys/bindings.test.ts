import { afterEach, describe, expect, test } from "bun:test";
import { config } from "../../src/core/config";
import { registerCommand } from "../../src/core/registry";
import { conflictsOf, effectiveBindings } from "../../src/keys";
import type { KeyCommand } from "../../src/keys";

const undo: Array<() => void> = [];
function reg(def: Partial<KeyCommand> & { id: string; scope: string }): void {
  undo.push(registerCommand({ title: def.id, run() {}, ...def }));
}
function find(id: string) {
  return effectiveBindings().get().find((b) => b.id === id);
}

afterEach(() => {
  for (const u of undo.splice(0)) u();
  config.set({});
});

describe("effectiveBindings", () => {
  test("defaults are normalised", () => {
    reg({ id: "t.a", scope: "global", keys: ["ctrl+shift+p", "f1"] });
    expect(find("t.a")?.bindings).toEqual([["Ctrl+Shift+P"], ["F1"]]);
  });
  test("an override replaces the defaults", () => {
    reg({ id: "t.a", scope: "global", keys: ["Ctrl+A"] });
    config.set({ keybindings: { "t.a": ["Ctrl+K ctrl+s"] } });
    expect(find("t.a")?.bindings).toEqual([["Ctrl+K", "Ctrl+S"]]);
    expect(find("t.a")?.overridden).toBe(true);
  });
  test("an empty list unbinds", () => {
    reg({ id: "t.a", scope: "global", keys: ["Ctrl+A"] });
    config.set({ keybindings: { "t.a": [] } });
    expect(find("t.a")?.bindings).toEqual([]);
  });
  test("a missing id keeps the defaults", () => {
    reg({ id: "t.a", scope: "global", keys: ["Ctrl+A"] });
    config.set({ keybindings: { "t.other": [] } });
    expect(find("t.a")?.bindings).toEqual([["Ctrl+A"]]);
    expect(find("t.a")?.overridden).toBe(false);
  });
  test("invalid chords are dropped and the list is capped at 4", () => {
    reg({ id: "t.a", scope: "global" });
    config.set({ keybindings: { "t.a": ["nope+x", "A", "B", "C", "D", "E"] } });
    expect(find("t.a")?.bindings).toEqual([["A"], ["B"], ["C"], ["D"]]);
  });
});

describe("conflictsOf", () => {
  test("same chord in one scope", () => {
    reg({ id: "v.a", scope: "v", keys: ["Ctrl+T"] });
    reg({ id: "v.b", scope: "v", keys: ["Ctrl+W"] });
    expect(conflictsOf("ctrl+t", "v", { selfId: "v.b" }).map((c) => c.id)).toEqual(["v.a"]);
    expect(conflictsOf("ctrl+t", "v", { selfId: "v.a" })).toEqual([]);
  });
  test("global against a view, not view against view", () => {
    reg({ id: "g.a", scope: "global", keys: ["Ctrl+L"] });
    reg({ id: "x.a", scope: "x", keys: ["Ctrl+M"] });
    reg({ id: "y.a", scope: "y", keys: ["Ctrl+M"] });
    expect(conflictsOf("Ctrl+L", "x").map((c) => c.id)).toEqual(["g.a"]);
    expect(conflictsOf("Ctrl+M", "y", { selfId: "y.a" })).toEqual([]);
    expect(conflictsOf("Ctrl+M", "global").map((c) => c.id).sort()).toEqual(["x.a", "y.a"]);
  });
  test("start of a longer binding", () => {
    reg({ id: "g.k", scope: "global", keys: ["Ctrl+K Ctrl+S"] });
    expect(conflictsOf("Ctrl+K", "global").map((c) => c.id)).toEqual(["g.k"]);
    expect(conflictsOf("Ctrl+K Ctrl+S Ctrl+X", "global").map((c) => c.id)).toEqual(["g.k"]);
  });
  test("different focus scopes never conflict", () => {
    reg({ id: "e.find", scope: "explorer", keys: ["Ctrl+Shift+F"] });
    reg({ id: "terminal.find", scope: "explorer", keys: ["Ctrl+Shift+F"], focus: "terminal" });
    expect(conflictsOf("Ctrl+Shift+F", "explorer", { selfId: "terminal.find", focus: "terminal" })).toEqual([]);
    expect(conflictsOf("Ctrl+Shift+F", "explorer", { selfId: "e.find" })).toEqual([]);
  });
  test("an invalid binding has no conflicts", () => {
    expect(conflictsOf("nope+x", "global")).toEqual([]);
  });
});
