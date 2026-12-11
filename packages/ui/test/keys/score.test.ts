import { describe, expect, test } from "bun:test";
import { cleanQuery, filterItems, scoreItem, type PaletteItem } from "../../src/keys/score";

const item = (id: string, label: string, keywords: string[]): PaletteItem => ({ id, group: "g", label, keywords, run() {} });

describe("scoreItem", () => {
  const it = { label: "Open Settings", keywords: ["settings", "preferences"] };
  test("keyword tiers", () => {
    expect(scoreItem(it, "settings")).toBe(90);
    expect(scoreItem(it, "sett")).toBe(60);
    expect(scoreItem(it, "ences")).toBe(30);
  });
  test("label tiers", () => {
    expect(scoreItem({ label: "Open Settings", keywords: ["x"] }, "open")).toBe(50);
    expect(scoreItem({ label: "Open Settings", keywords: ["x"] }, "tings")).toBe(20);
  });
  test("no match scores 0", () => {
    expect(scoreItem(it, "zzz")).toBe(0);
  });
  test("first word equal to the first keyword narrows to the label", () => {
    const theme = { label: "Theme: Ink", keywords: ["theme", "ink"] };
    expect(scoreItem(theme, "theme ink")).toBe(100);
    expect(scoreItem(theme, "theme dusk")).toBe(0);
  });
});

describe("cleanQuery", () => {
  test("trims, lower-cases and strips one leading prompt", () => {
    expect(cleanQuery("  :Foo ")).toBe("foo");
    expect(cleanQuery(">bar")).toBe("bar");
    expect(cleanQuery("::x")).toBe(":x");
  });
});

describe("filterItems", () => {
  const items = [item("a", "Alpha", ["alpha"]), item("b", "Beta", ["beta"]), item("c", "Gamma beta", ["gamma"])];
  test("empty query keeps order", () => {
    expect(filterItems(items, "").map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(filterItems(items, ":").map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
  test("best first", () => {
    expect(filterItems(items, "beta").map((i) => i.id)).toEqual(["b", "c"]);
  });
  test("limit 60", () => {
    const many = Array.from({ length: 80 }, (_, i) => item(`i${i}`, `Item ${i}`, [`i${i}`]));
    expect(filterItems(many, "").length).toBe(60);
    expect(filterItems(many, "item").length).toBe(60);
  });
});
