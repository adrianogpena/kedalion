import { notReady } from "./context";

/** A value a static module gets in `start`; reading it before that throws `notReady`. */
export interface Late<T> {
  set(value: T): void;
  get(): T;
  /** True once `set` was called. */
  readonly ready: boolean;
}

export function late<T>(what = "module dependency"): Late<T> {
  let value: T | undefined;
  let isSet = false;
  return {
    set(v) {
      value = v;
      isSet = true;
    },
    get() {
      if (!isSet) throw notReady(what);
      return value as T;
    },
    get ready() {
      return isSet;
    },
  };
}
