import { expect, test } from "bun:test";
import { computed, effect, signal } from "../../src/core/signal";

test("subscribe does not call at once and stops after unsubscribe", () => {
  const s = signal(1);
  const seen: number[] = [];
  const off = s.subscribe((v) => seen.push(v));
  expect(seen).toEqual([]);
  s.set(2);
  s.set(2);
  off();
  s.set(3);
  expect(seen).toEqual([2]);
});

test("effect runs now and on change, and stops when disposed", () => {
  const a = signal(1);
  const b = signal(10);
  const seen: number[] = [];
  const stop = effect(() => {
    seen.push(a.get() + b.get());
  });
  a.set(2);
  b.set(20);
  stop();
  a.set(3);
  expect(seen).toEqual([11, 12, 22]);
});

test("computed follows its sources and is read-only", () => {
  const a = signal(2);
  const double = computed(() => a.get() * 2);
  expect(double.get()).toBe(4);
  a.set(5);
  expect(double.get()).toBe(10);
  expect(() => double.set(1)).toThrow();
});
