import { afterEach, beforeEach, expect, test } from "bun:test";
import { createErrorBar, createNotice, createToasts, NOTICE_MS, STARTUP_KEY, TOAST_ERROR_MS, TOAST_INFO_MS, TOAST_MAX, type Timer } from "../../src/overlays/toasts";
import { useDom } from "../dom";

useDom();

let box: HTMLElement;
let timers: { fn: () => void; ms: number; live: boolean }[];
const timer: Timer = (fn, ms) => {
  const t = { fn, ms, live: true };
  timers.push(t);
  return () => {
    t.live = false;
  };
};
const texts = () => [...box.querySelectorAll(".nc-toast-text")].map((n) => n.textContent);

beforeEach(() => {
  timers = [];
  box = document.createElement("div");
  document.body.appendChild(box);
});
afterEach(() => box.remove());

test("keeps at most 3 toasts and drops the oldest", () => {
  const t = createToasts(box, timer);
  for (const text of ["a", "b", "c", "d"]) t.toast({ level: "info", text });
  expect(TOAST_MAX).toBe(3);
  expect(texts()).toEqual(["b", "c", "d"]);
});

test("info lasts 4 s, error 10 s", () => {
  const t = createToasts(box, timer);
  t.toast({ level: "info", text: "i" });
  t.toast({ level: "error", text: "e" });
  expect(timers.map((x) => x.ms)).toEqual([TOAST_INFO_MS, TOAST_ERROR_MS]);
  expect(TOAST_INFO_MS).toBe(4000);
  expect(TOAST_ERROR_MS).toBe(10_000);
  timers[0]!.fn();
  expect(texts()).toEqual(["e"]);
});

test("the same key replaces the toast in place and restarts its timer", () => {
  const t = createToasts(box, timer);
  t.toast({ key: "p", level: "info", text: "10%" });
  t.toast({ level: "info", text: "other" });
  t.toast({ key: "p", level: "info", text: "50%" });
  expect(texts()).toEqual(["50%", "other"]);
  expect(timers[0]!.live).toBe(false);
});

test("the startup toast has no timeout and is dropped last", () => {
  const t = createToasts(box, timer);
  t.toast({ key: STARTUP_KEY, level: "info", text: "start" });
  expect(timers.length).toBe(0);
  for (const text of ["a", "b", "c"]) t.toast({ level: "info", text });
  expect(texts()).toEqual(["start", "b", "c"]);
});

test("a toast action runs and closes the toast; Escape path closes the newest", () => {
  const t = createToasts(box, timer);
  let ran = 0;
  t.toast({ level: "info", text: "a", action: { label: "Go", run: () => ran++ } });
  t.toast({ level: "info", text: "b" });
  expect(t.closeNewest()).toBe(true);
  expect(texts()).toEqual(["a"]);
  (box.querySelector(".nc-toast .nc-btn:not([data-icon])") as HTMLElement).click();
  expect(ran).toBe(1);
  expect(t.count()).toBe(0);
  expect(t.closeNewest()).toBe(false);
});

test("a progress toast has no timeout, updates in place and is closed by dismiss", () => {
  const t = createToasts(box, timer);
  t.toast({ key: "up", level: "info", text: "Adding", progress: {} });
  const node = box.querySelector(".nc-toast")!;
  const bar = node.querySelector("progress")!;
  expect(timers.length).toBe(0);
  expect(bar.hasAttribute("value")).toBe(false);
  t.toast({ key: "up", level: "info", text: "2 of 4", progress: { done: 2, total: 4 } });
  expect(box.querySelector(".nc-toast")).toBe(node);
  expect([bar.value, bar.max, texts()[0]]).toEqual([2, 4, "2 of 4"]);
  t.toast({ key: "up", level: "info", text: "Done" });
  expect(box.querySelector("progress")).toBeNull();
  expect(timers.map((x) => x.ms)).toEqual([TOAST_INFO_MS]);
  t.dismiss("up");
  t.dismiss("none");
  expect(t.count()).toBe(0);
});

test("a progress toast is outside the limit of 3", () => {
  const t = createToasts(box, timer);
  for (const text of ["a", "b", "c"]) t.toast({ level: "info", text });
  t.toast({ key: "up", level: "info", text: "p", progress: {} });
  expect(texts()).toEqual(["a", "b", "c", "p"]);
  t.toast({ level: "info", text: "d" });
  expect(texts()).toEqual(["b", "c", "p", "d"]);
  t.toast({ key: "up", level: "info", text: "done" });
  expect(texts()).toEqual(["c", "done", "d"]);
});

test("the notice line lasts 3000 ms and a new text restarts it", () => {
  const n = document.createElement("div");
  const line = createNotice(n, timer);
  line.notice("Copied");
  expect(n.textContent).toBe("Copied");
  expect(n.hidden).toBe(false);
  expect(timers[0]!.ms).toBe(NOTICE_MS);
  expect(NOTICE_MS).toBe(3000);
  line.notice("Again");
  expect(timers[0]!.live).toBe(false);
  timers[1]!.fn();
  expect(n.hidden).toBe(true);
});

test("the error bar holds one entry per key and removes it on undefined", () => {
  const n = document.createElement("div");
  document.body.appendChild(n);
  const bar = createErrorBar(n);
  bar.errorBar("a", "first");
  bar.errorBar("a", "second");
  bar.errorBar("b", "other");
  expect([...n.querySelectorAll(".nc-banner-text")].map((x) => x.textContent)).toEqual(["second", "other"]);
  bar.errorBar("a", undefined);
  expect(n.querySelectorAll(".nc-banner").length).toBe(1);
  bar.destroy();
  n.remove();
});
