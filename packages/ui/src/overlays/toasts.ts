import type { Action, ToastOptions } from "../core/services";
import { uiOverlaysStrings as S } from "@kedalion/strings";
import { el, hidePopover, icon, iconButton, showPopover } from "./dom";

export const TOAST_MAX = 3;
export const TOAST_INFO_MS = 4000;
export const TOAST_ERROR_MS = 10_000;
export const NOTICE_MS = 3000;
/** A toast with this key (the startup notice) has no timeout and is dropped last. */
export const STARTUP_KEY = "startup";

export type Timer = (fn: () => void, ms: number) => () => void;
export const realTimer: Timer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

type Entry = {
  key?: string;
  progress: boolean;
  node: HTMLElement;
  ms: number;
  stop?: () => void;
  started: number;
  remaining: number;
  close(): void;
};

export type Toasts = {
  toast(opts: ToastOptions): void;
  dismiss(key: string): void;
  /** Closes the newest toast; false when there is none. */
  closeNewest(): boolean;
  count(): number;
  destroy(): void;
};

const toneClass = (level: ToastOptions["level"]): string => (level === "error" ? "nc-tone-crit" : "nc-tone-info");

export function createToasts(box: HTMLElement, timer: Timer = realTimer): Toasts {
  const entries: Entry[] = [];

  function build(opts: ToastOptions, entry: Entry): HTMLElement {
    const node = el("div", `nc-toast ${toneClass(opts.level)}`);
    node.append(icon(opts.level === "error" ? "alert" : "info"));
    node.append(el("span", "nc-toast-text", {}, opts.text));
    if (opts.action) node.append(actionButton(opts.action, entry));
    const x = iconButton("x", S.close);
    x.addEventListener("click", () => entry.close());
    node.append(x);
    if (opts.progress) {
      node.classList.add("ov-toast-progress");
      const bar = el("progress", "ov-toast-bar");
      fill(bar, opts);
      node.append(bar);
    }
    node.addEventListener("mouseenter", () => pause(entry));
    node.addEventListener("mouseleave", () => resume(entry));
    return node;
  }

  function fill(bar: HTMLProgressElement, opts: ToastOptions): void {
    const { done = 0, total } = opts.progress ?? {};
    bar.setAttribute("aria-label", opts.text);
    if (total !== undefined && total > 0) {
      bar.max = total;
      bar.value = Math.min(done, total);
    } else bar.removeAttribute("value");
  }

  /** Updates a shown progress toast without a new node, which would fade in again. */
  function update(entry: Entry, opts: ToastOptions): boolean {
    const bar = entry.node.querySelector("progress");
    if (!bar || !opts.progress || opts.action || entry.node.querySelector(".nc-btn:not([data-icon])")) return false;
    if (!entry.node.classList.contains(toneClass(opts.level))) return false;
    entry.node.querySelector(".nc-toast-text")!.textContent = opts.text;
    fill(bar, opts);
    return true;
  }

  /** Drops the oldest plain toasts until `room` more fit; progress toasts are outside the limit. */
  function trim(room: number, keep?: Entry): void {
    for (;;) {
      const plain = entries.filter((e) => !e.progress);
      if (plain.length + room <= TOAST_MAX) return;
      const drop = plain.find((e) => e.key !== STARTUP_KEY && e !== keep) ?? plain.find((e) => e !== keep);
      if (!drop) return;
      remove(drop);
    }
  }

  function actionButton(action: Action, entry: Entry): HTMLButtonElement {
    const b = el("button", "nc-btn", { type: "button", "data-size": "sm" }, action.label);
    b.addEventListener("click", () => {
      action.run();
      entry.close();
    });
    return b;
  }

  function arm(entry: Entry, ms: number): void {
    entry.stop?.();
    entry.stop = undefined;
    if (ms <= 0) return;
    entry.remaining = ms;
    entry.started = Date.now();
    entry.stop = timer(() => entry.close(), ms);
  }

  function pause(entry: Entry): void {
    if (!entry.stop) return;
    entry.stop();
    entry.stop = undefined;
    entry.remaining = Math.max(0, entry.remaining - (Date.now() - entry.started));
  }

  function resume(entry: Entry): void {
    if (entry.ms <= 0 || entry.stop) return;
    arm(entry, entry.remaining);
  }

  function remove(entry: Entry): void {
    entry.stop?.();
    entry.stop = undefined;
    const i = entries.indexOf(entry);
    if (i < 0) return;
    entries.splice(i, 1);
    entry.node.remove();
    if (entries.length === 0) hidePopover(box);
  }

  function msFor(opts: ToastOptions): number {
    if (opts.key === STARTUP_KEY || opts.progress) return 0;
    return opts.level === "error" ? TOAST_ERROR_MS : TOAST_INFO_MS;
  }

  return {
    toast(opts) {
      const same = opts.key !== undefined ? entries.find((e) => e.key === opts.key) : undefined;
      if (same && update(same, opts)) return;
      const entry: Entry = same ?? { key: opts.key, progress: false, node: document.createElement("div"), ms: 0, started: 0, remaining: 0, close: () => {} };
      entry.close = () => remove(entry);
      entry.progress = opts.progress !== undefined;
      entry.ms = msFor(opts);
      const node = build(opts, entry);
      if (same) {
        same.node.replaceWith(node);
        same.node = node;
        if (!entry.progress) trim(0, entry);
      } else {
        entry.node = node;
        if (!entry.progress) trim(1);
        entries.push(entry);
        box.append(node);
      }
      showPopover(box);
      entry.stop?.();
      entry.stop = undefined;
      arm(entry, entry.ms);
    },
    dismiss(key) {
      entries.find((e) => e.key === key)?.close();
    },
    closeNewest() {
      const last = entries[entries.length - 1];
      if (!last) return false;
      last.close();
      return true;
    },
    count: () => entries.length,
    destroy() {
      for (const e of [...entries]) remove(e);
    },
  };
}

export type NoticeLine = { notice(text: string): void; destroy(): void };

export function createNotice(node: HTMLElement, timer: Timer = realTimer): NoticeLine {
  let stop: (() => void) | undefined;
  node.hidden = true;
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", "polite");
  return {
    notice(text) {
      node.textContent = text;
      node.hidden = false;
      stop?.();
      stop = timer(() => {
        node.hidden = true;
        stop = undefined;
      }, NOTICE_MS);
    },
    destroy() {
      stop?.();
      node.hidden = true;
    },
  };
}

export type ErrorBar = { errorBar(key: string, text: string | undefined, action?: Action): void; clear(): void; destroy(): void };

/** A popup at the top of the view; entries are keyed and cleared on the next action. */
export function createErrorBar(node: HTMLElement): ErrorBar {
  const items = new Map<string, HTMLElement>();
  let armed = false;

  function drop(key: string): void {
    items.get(key)?.remove();
    items.delete(key);
  }

  function clear(): void {
    for (const key of [...items.keys()]) drop(key);
    armed = false;
  }

  const onAction = (e: Event): void => {
    if (!armed || items.size === 0) return;
    if (e.target instanceof Node && node.contains(e.target)) return;
    clear();
  };
  document.addEventListener("pointerdown", onAction, true);
  document.addEventListener("keydown", onAction, true);

  return {
    errorBar(key, text, action) {
      drop(key);
      if (text === undefined) return;
      const banner = el("div", "nc-banner nc-tone-crit", { role: "alert" });
      banner.append(icon("alert"), el("div", "nc-banner-text", {}, text));
      const act = el("span", "nc-banner-act");
      if (action) {
        const b = el("button", "nc-btn", { type: "button", "data-size": "sm" }, action.label);
        b.addEventListener("click", () => {
          action.run();
          drop(key);
        });
        act.append(b);
      }
      const x = iconButton("x", S.dismiss);
      x.addEventListener("click", () => drop(key));
      act.append(x);
      banner.append(act);
      items.set(key, banner);
      node.append(banner);
      setTimeout(() => {
        armed = items.size > 0;
      }, 0);
    },
    clear,
    destroy() {
      clear();
      document.removeEventListener("pointerdown", onAction, true);
      document.removeEventListener("keydown", onAction, true);
    },
  };
}
