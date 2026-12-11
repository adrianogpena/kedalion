import { expect, test } from "bun:test";
import { generalExtras, nightShiftReason, zoomOptions } from "../../src/settings-pages";
import { useDom } from "../dom";

useDom();

const ctx = (depth: string, value: boolean, saved: unknown[] = []) => ({
  key: "appearance.nightShift",
  value,
  get: (k: string) => (k === "appearance.depth" ? depth : undefined),
  save: async (v: unknown) => void saved.push(v),
});

test("night shift is disabled on Paper with its reason", () => {
  const host = document.createElement("div");
  generalExtras()["appearance.nightShift"]!.custom!(host, ctx("paper", false));
  expect(host.querySelector<HTMLInputElement>("[data-ns]")!.disabled).toBe(true);
  expect(host.querySelector("#sp-ns-why")!.textContent).toBe(nightShiftReason("paper"));
});

test("night shift saves when a dark depth is chosen", () => {
  const host = document.createElement("div");
  const saved: unknown[] = [];
  generalExtras()["appearance.nightShift"]!.custom!(host, ctx("ink", false, saved));
  const box = host.querySelector<HTMLInputElement>("[data-ns]")!;
  expect(box.disabled).toBe(false);
  box.checked = true;
  box.dispatchEvent(new Event("change", { bubbles: true }));
  expect(saved).toEqual([true]);
});

test("Paper is blocked while night shift is on", () => {
  const blocked = generalExtras()["appearance.depth"]!.blocked!;
  const get = (v: boolean) => (k: string) => (k === "appearance.nightShift" ? v : undefined);
  expect(blocked("paper", get(true))).toBeTruthy();
  expect(blocked("paper", get(false))).toBeUndefined();
  expect(blocked("ink", get(true))).toBeUndefined();
});

test("a hand-edited zoom shows as its own entry", () => {
  expect(zoomOptions(1.1)).toContain(110);
  expect(zoomOptions(1.05)).toContain(105);
});
