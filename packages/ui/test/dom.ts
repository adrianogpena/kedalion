import { afterAll, beforeAll } from "bun:test";
import { Window } from "happy-dom";

const KEEP = new Set([
  "fetch",
  "Request",
  "Response",
  "Headers",
  "WebSocket",
  "FormData",
  "Blob",
  "File",
  "URL",
  "URLSearchParams",
  "AbortController",
  "AbortSignal",
  "TextEncoder",
  "TextDecoder",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "clearImmediate",
  "queueMicrotask",
  "structuredClone",
  "performance",
  "console",
  "process",
  "Buffer",
  "globalThis",
  "undefined",
  "NaN",
  "Infinity",
]);

const JS_BUILTIN = /^(Object|Function|Array|String|Number|Boolean|Symbol|BigInt|Math|JSON|Date|RegExp|Error|\w*Error|Promise|Proxy|Reflect|Map|Set|WeakMap|WeakSet|WeakRef|ArrayBuffer|SharedArrayBuffer|DataView|Atomics|Intl|Iterator|\w*Array|eval|isNaN|isFinite|parseInt|parseFloat|escape|unescape|encodeURI|decodeURI|encodeURIComponent|decodeURIComponent)$/;

type Saved = Map<string, PropertyDescriptor | undefined>;

/**
 * Registers happy-dom on `globalThis` in `beforeAll` and removes it in `afterAll`.
 * Network and timer globals (`fetch`, `Request`, `Response`, `WebSocket`, ...) stay native.
 */
export function useDom(): void {
  let saved: Saved | undefined;
  let win: Window | undefined;

  beforeAll(() => {
    const w = new Window({ url: "http://127.0.0.1:27610/" });
    win = w;
    saved = new Map();
    const g = globalThis as unknown as Record<string, unknown>;
    const src = w as unknown as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(w)) {
      if (KEEP.has(key) || JS_BUILTIN.test(key)) continue;
      let value: unknown;
      try {
        value = src[key];
      } catch {
        continue;
      }
      if (typeof value === "function" && /^[a-z]/.test(key)) value = (value as (...a: unknown[]) => unknown).bind(w);
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      try {
        Object.defineProperty(globalThis, key, { value, configurable: true, writable: true, enumerable: false });
      } catch {
        saved.delete(key);
      }
    }
    saved.set("window", Object.getOwnPropertyDescriptor(globalThis, "window"));
    g.window = w;
  });

  afterAll(async () => {
    await win?.happyDOM.close();
    for (const [key, desc] of saved ?? []) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as unknown as Record<string, unknown>)[key];
    }
    saved = undefined;
    win = undefined;
  });
}
