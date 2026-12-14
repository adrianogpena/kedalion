import type { confirmPayload } from "@kedalion/contract";
import type { z } from "zod";
import { randomHex } from "./auth";

export interface ConfirmQuestion {
  title: string;
  message: string;
  ok?: string;
  okKey?: string;
  danger?: boolean;
  input?: "passphrase";
  cancel?: string;
  alt?: { label: string; danger?: boolean };
  required?: boolean;
}

export interface ConfirmResult {
  ok: boolean;
  choice?: "alt";
  value?: string;
  reason?: "noWindow";
}

export interface ConfirmAnswer {
  id: string;
  ok: boolean;
  choice?: "alt";
  value?: string;
}

export interface AskOptions {
  /** The page the caller names (a settings save names the page that sent it). */
  page?: string;
  /** The quit dialog: goes ahead of every queued question. */
  quit?: boolean;
  /** Withdraws the question (it closes on the page); the promise resolves `{ok:false}`. */
  signal?: AbortSignal;
}

/** What a page receives: the question, or the withdrawal of an open one. */
export type ConfirmMessage = z.infer<typeof confirmPayload>;

export interface ConfirmOptions {
  /** Sends a message to one page (its control-socket connection). */
  deliver(page: string, message: ConfirmMessage): void;
  /** Shows and focuses the window; called when a question finds no page. */
  reveal?(): void | Promise<void>;
  noWindowMs?: number;
  setTimer?(fn: () => void, ms: number): () => void;
}

export interface Confirm {
  ask(q: ConfirmQuestion, opts?: AskOptions): Promise<ConfirmResult>;
  /** An answer is accepted only from the page that received the question. Returns whether it was taken. */
  answer(page: string, answer: ConfirmAnswer): boolean;
  connectPage(page: string, info?: { popout?: boolean }): void;
  disconnectPage(page: string): void;
  setFocus(page: string, focused: boolean): void;
  /** A confirmed quit withdraws pending questions (not the quit dialog itself). */
  withdrawAll(): void;
  pending(): number;
}

interface Item {
  id: string;
  q: ConfirmQuestion;
  opts: AskOptions;
  resolve(r: ConfirmResult): void;
  /** The page that currently shows it. */
  shownOn?: string;
  cancelTimer?: () => void;
}

interface Page {
  id: string;
  popout: boolean;
  seq: number;
  focused: boolean;
}

export function createConfirm(options: ConfirmOptions): Confirm {
  const noWindowMs = options.noWindowMs ?? 10_000;
  const setTimer =
    options.setTimer ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });
  const pages = new Map<string, Page>();
  const queue: Item[] = [];
  let active: Item | undefined;
  let seq = 0;

  function targetFor(item: Item): string | undefined {
    if (item.opts.page !== undefined && pages.has(item.opts.page)) return item.opts.page;
    const all = [...pages.values()].sort((a, b) => b.seq - a.seq);
    return (all.find((p) => !p.popout) ?? all[0])?.id;
  }

  function finish(item: Item, result: ConfirmResult): void {
    item.cancelTimer?.();
    item.cancelTimer = undefined;
    if (item.shownOn !== undefined && pages.has(item.shownOn)) options.deliver(item.shownOn, { id: item.id, withdraw: true });
    item.shownOn = undefined;
    if (active === item) active = undefined;
    const i = queue.indexOf(item);
    if (i >= 0) queue.splice(i, 1);
    item.resolve(result);
    pump();
  }

  function pump(): void {
    if (active || queue.length === 0) return;
    const item = queue[0]!;
    queue.shift();
    active = item;
    show(item);
  }

  function show(item: Item): void {
    item.cancelTimer?.();
    item.cancelTimer = undefined;
    const page = targetFor(item);
    if (page === undefined) {
      void options.reveal?.();
      item.cancelTimer = setTimer(() => {
        item.cancelTimer = undefined;
        finish(item, { ok: false, reason: "noWindow" });
      }, noWindowMs);
      return;
    }
    item.shownOn = page;
    options.deliver(page, { id: item.id, ...item.q });
  }

  return {
    ask(q, opts = {}) {
      return new Promise<ConfirmResult>((resolve) => {
        const item: Item = { id: randomHex(8), q, opts, resolve };
        if (opts.signal?.aborted) return resolve({ ok: false });
        opts.signal?.addEventListener("abort", () => finish(item, { ok: false }), { once: true });
        if (opts.quit) {
          if (active && !active.opts.quit) {
            const shown = active;
            shown.cancelTimer?.();
            shown.cancelTimer = undefined;
            if (shown.shownOn !== undefined) options.deliver(shown.shownOn, { id: shown.id, withdraw: true });
            shown.shownOn = undefined;
            active = undefined;
            queue.unshift(shown);
          }
          queue.unshift(item);
        } else {
          queue.push(item);
        }
        pump();
      });
    },
    answer(page, a) {
      if (!active || active.id !== a.id || active.shownOn !== page) return false;
      const item = active;
      item.shownOn = undefined;
      const r: ConfirmResult = { ok: a.ok === true };
      if (a.choice === "alt" && item.q.alt && r.ok) r.choice = "alt";
      if (r.ok && item.q.input && typeof a.value === "string") r.value = a.value;
      finish(item, r);
      return true;
    },
    connectPage(id, info = {}) {
      pages.set(id, { id, popout: info.popout === true, seq: ++seq, focused: false });
      if (active && active.shownOn === undefined) show(active);
    },
    disconnectPage(id) {
      pages.delete(id);
      if (active && active.shownOn === id) {
        active.shownOn = undefined;
        show(active);
      }
    },
    setFocus(id, focused) {
      const p = pages.get(id);
      if (p) p.focused = focused;
    },
    withdrawAll() {
      for (const item of [...queue, ...(active ? [active] : [])]) {
        if (!item.opts.quit) finish(item, { ok: false });
      }
    },
    pending: () => queue.length + (active ? 1 : 0),
  };
}
