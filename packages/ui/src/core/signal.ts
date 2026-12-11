export type Signal<T> = {
  get(): T;
  set(v: T): void;
  subscribe(fn: (v: T) => void): () => void;
};

type Observer = { run(): void; sources: Set<Set<Observer>> };

let current: Observer | undefined;

export function signal<T>(initial: T): Signal<T> {
  let value = initial;
  const subscribers = new Set<(v: T) => void>();
  const observers = new Set<Observer>();
  return {
    get() {
      if (current) {
        observers.add(current);
        current.sources.add(observers);
      }
      return value;
    },
    set(v) {
      if (Object.is(v, value)) return;
      value = v;
      for (const fn of [...subscribers]) fn(v);
      for (const o of [...observers]) o.run();
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
  };
}

/** Runs `fn` now and again whenever a signal it read changes. Returns the stop function. */
export function effect(fn: () => void | (() => void)): () => void {
  let cleanup: void | (() => void);
  let stopped = false;
  const observer: Observer = {
    sources: new Set(),
    run() {
      if (stopped) return;
      for (const s of observer.sources) s.delete(observer);
      observer.sources.clear();
      if (typeof cleanup === "function") cleanup();
      const prev = current;
      current = observer;
      try {
        cleanup = fn();
      } finally {
        current = prev;
      }
    },
  };
  observer.run();
  return () => {
    stopped = true;
    for (const s of observer.sources) s.delete(observer);
    observer.sources.clear();
    if (typeof cleanup === "function") cleanup();
    cleanup = undefined;
  };
}

/** A read-only signal derived from other signals. `set` throws. */
export function computed<T>(fn: () => T): Signal<T> {
  const inner = signal<T>(undefined as T);
  effect(() => {
    inner.set(fn());
  });
  return {
    get: inner.get,
    set() {
      throw new Error("A computed signal is read-only.");
    },
    subscribe: inner.subscribe,
  };
}
