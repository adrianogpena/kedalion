import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { createHost, type Source } from "../src";

export function setup() {
  const m = createTestModuleContext();
  coreMigration1.up(m.db);
  let clock = 1_000_000;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const published: { name: string; data: unknown }[] = [];
  const states: { name: string; data: unknown }[] = [];
  const host = createHost({
    db: m.db,
    publish: (name, data) => void (name.startsWith("collectorState.") ? states : published).push({ name, data }),
    now: () => clock,
    setTimer: (fn, ms) => {
      const t = { at: clock + ms, fn, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
  });
  const pending = () => timers.filter((t) => t.live).map((t) => t.at - clock);
  const advance = async (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const next = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      next.live = false;
      clock = Math.max(clock, next.at);
      next.fn();
      await flush();
    }
    clock = end;
  };
  return { m, host, published, states, pending, advance, now: () => clock, setNow: (n: number) => void (clock = n) };
}

export const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

export function counting(over: Partial<Source<{ n?: number }, unknown>> = {}) {
  const calls: { config: unknown; signal: AbortSignal; resolve(v: unknown): void; reject(e: unknown): void; partial(d: unknown): void }[] = [];
  const source: Source<{ n?: number }, unknown> = {
    id: "demo",
    ttl: 60_000,
    clean: (raw) => ({ ...(raw as object) }),
    fetch: (config, fc) =>
      new Promise((resolve, reject) => {
        calls.push({ config, signal: fc.signal, resolve, reject, partial: fc.partial as (d: unknown) => void });
        fc.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    ...over,
  };
  return { source, calls };
}
