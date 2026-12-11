import { expect, test } from "bun:test";
import { createRecorder } from "../../src/settings-pages/recorder";

const make = (existing = false, timeout = 1500) => createRecorder({ timeout: () => timeout, existing });

test("steps within the timeout join into a sequence", () => {
  const r = make();
  r.feed("Ctrl+K", 0);
  r.feed("Ctrl+S", 1000);
  expect(r.value()).toBe("Ctrl+K Ctrl+S");
});

test("a step after the timeout starts a new sequence", () => {
  const r = make();
  r.feed("Ctrl+K", 0);
  r.feed("Ctrl+S", 2000);
  expect(r.value()).toBe("Ctrl+S");
});

test("a fourth step starts over", () => {
  const r = make();
  r.feed("A", 0);
  r.feed("B", 10);
  r.feed("C", 20);
  r.feed("D", 30);
  expect(r.value()).toBe("D");
});

test("backspace removes the last step, then marks an existing binding removed", () => {
  const r = make(true);
  r.feed("Ctrl+K", 0);
  r.feed("Ctrl+S", 10);
  r.backspace();
  expect(r.value()).toBe("Ctrl+K");
  r.backspace();
  expect(r.removed()).toBe(false);
  r.backspace();
  expect(r.removed()).toBe(true);
  expect(r.value()).toBe("");
});

test("backspace on a new binding never marks it removed", () => {
  const r = make(false);
  r.backspace();
  expect(r.removed()).toBe(false);
});

test("typed text is normalised and an invalid one is flagged", () => {
  const r = make();
  r.type("ctl+k esc");
  expect(r.value()).toBe("Ctrl+K Escape");
  r.type("nonsense+");
  expect(r.typedInvalid()).toBe(true);
  expect(r.value()).toBe("");
});
