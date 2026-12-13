import type { BrowserRule } from "@kedalion/contract/browser";
import { RpcError } from "../../../../ui/src/core/rpc";
import { effect } from "../../../../ui/src/core/signal";
import "../../css/devtools-rules.css";
import { rulesStrings as S } from "../../strings/devtools-rules";
import type { MountPane } from "../types";

const MAX_RULES = 50;
const POLL_MS = 2000;
const DELAY_MAX = 60000;

const icon = (name: string) => `<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const newId = () => Math.random().toString(36).slice(2, 10);

function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf(":");
    const name = line.slice(0, at).trim();
    if (at > 0 && name) out[name] = line.slice(at + 1).trim();
  }
  return out;
}

function result(r: BrowserRule): { text: string; title: string } {
  if (r.action === "block") return { text: S.blocked, title: "" };
  if (r.action === "mock") return { text: `${r.status ?? 200} ${r.contentType ?? ""} ${(r.body ?? "").slice(0, 40)}`, title: r.body ?? "" };
  const lines = Object.entries(r.headers ?? {}).map(([k, v]) => `${k}: ${v}`);
  return { text: lines.join(", ").slice(0, 50), title: lines.join("\n") };
}

function cell(tr: HTMLTableRowElement, text: string, title = ""): HTMLTableCellElement {
  const td = tr.insertCell();
  td.textContent = text;
  if (title) td.title = title;
  return td;
}

export const mountRules: MountPane = (el, dt, visible) => {
  const ctx = dt.browser;
  el.innerHTML =
    `<form class="br-dt-rules-form" novalidate>` +
    `<div class="br-dt-rules-row"><label>${S.pattern}<input class="nc-input" name="pattern" spellcheck="false" autocomplete="off" maxlength="2000" placeholder="${S.patternPlaceholder}"></label>` +
    `<label>${S.action}<select class="nc-input" name="action"><option value="block">${S.block}</option><option value="mock">${S.mock}</option><option value="modify">${S.modify}</option></select></label></div>` +
    `<div class="br-dt-rules-row"><label>${S.delay}<input class="nc-input" name="delay" type="text" inputmode="numeric" value="0"></label>` +
    `<label data-for="mock">${S.status}<input class="nc-input" name="status" type="text" inputmode="numeric" value="200"></label></div>` +
    `<div class="br-dt-rules-row" data-for="mock"><label>${S.contentType}<input class="nc-input" name="contentType" spellcheck="false" maxlength="200" value="application/json"></label>` +
    `<label>${S.body}<input class="nc-input" name="body" spellcheck="false" value="{}"></label></div>` +
    `<label data-for="modify">${S.headers}<textarea class="nc-input" name="headers" rows="2" spellcheck="false" placeholder="${S.headersPlaceholder}"></textarea></label>` +
    `<div class="br-dt-rules-act"><button class="nc-btn" data-size="sm" data-variant="primary" type="submit" disabled>${icon("plus")}${S.add}</button></div>` +
    `</form><div class="nc-devtools-scroll"></div>`;

  const form = el.querySelector("form")!;
  const list = el.querySelector<HTMLElement>(".nc-devtools-scroll")!;
  const addButton = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name=${name}]`)!;

  let rules: BrowserRule[] = [];
  let shape: string | undefined;
  let generation = 0;
  let busy = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let adding = false;
  let disposed = false;

  const paintForm = () => {
    const action = field("action").value;
    for (const part of form.querySelectorAll<HTMLElement>("[data-for]")) part.hidden = part.dataset.for !== action;
    addButton.disabled = adding || !field("pattern").value.trim();
  };

  const table = () => {
    const t = document.createElement("table");
    t.className = "nc-devtools-table br-dt-rules-table";
    t.innerHTML = `<thead><tr><th>${S.on}</th><th>${S.action}</th><th>${S.patternColumn}</th><th>${S.result}</th><th>${S.delayColumn}</th><th class="num">${S.hits}</th><th></th></tr></thead>`;
    const body = t.createTBody();
    for (const r of rules) {
      const tr = body.insertRow();
      tr.dataset.id = r.id;
      if (!r.enabled) tr.setAttribute("data-off", "");
      tr.insertCell().innerHTML = `<label class="nc-switch"><input type="checkbox" role="switch" aria-label="${S.enabled}"></label>`;
      tr.querySelector("input")!.checked = r.enabled;
      cell(tr, S[r.action]);
      cell(tr, r.pattern, r.pattern);
      const res = result(r);
      cell(tr, res.text, res.title);
      cell(tr, r.delayMs ? S.delayMs(r.delayMs) : "");
      cell(tr, "").className = "num";
      tr.insertCell().innerHTML = `<button class="nc-btn" data-variant="quiet" data-size="sm" data-icon type="button" data-delete aria-label="${S.delete}" title="${S.delete}">${icon("trash")}</button>`;
    }
    return t;
  };

  const show = (next: BrowserRule[]) => {
    rules = next;
    const nextShape = JSON.stringify(rules.map(({ hits: _hits, ...rest }) => rest));
    if (nextShape !== shape) {
      shape = nextShape;
      const focused = document.activeElement as HTMLElement | null;
      const row = focused && list.contains(focused) ? focused.closest("tr")?.dataset.id : undefined;
      const selector = focused?.hasAttribute("data-delete") ? "[data-delete]" : "input";
      if (rules.length === 0) {
        const empty = document.createElement("div");
        empty.className = "nc-devtools-msg";
        empty.textContent = S.empty;
        list.replaceChildren(empty);
      } else list.replaceChildren(table());
      if (row !== undefined) [...list.querySelectorAll("tr")].find((tr) => tr.dataset.id === row)?.querySelector<HTMLElement>(selector)?.focus();
    }
    const hits = list.querySelectorAll("tbody td.num");
    rules.forEach((r, i) => {
      if (hits[i]) hits[i].textContent = String(r.hits ?? 0);
    });
  };

  const report = (e: unknown) => {
    if (e instanceof RpcError && e.kind !== "internal") ctx.notice(e.message || S.failed);
    else ctx.error(e instanceof Error && e.message ? e.message : S.failed);
  };

  /** A reply that started before a change is dropped, so it never undoes what the change shows. */
  const load = async (quiet: boolean) => {
    if (busy > 0) return;
    const at = generation;
    try {
      const r = await ctx.call("rules.get", {});
      if (!disposed && at === generation) show(r.rules);
    } catch (e) {
      if (!disposed && !quiet) report(e);
    }
  };

  /** Sends the list read just before with `edit` applied; `edit` returns undefined to send nothing. */
  const change = (edit: (current: BrowserRule[]) => BrowserRule[] | undefined, done?: () => void): Promise<void> => {
    busy++;
    generation++;
    const run = queue.then(async () => {
      try {
        const current = (await ctx.call("rules.get", {})).rules;
        const next = edit(current);
        const reply = next ? (await ctx.call("rules.set", { rules: next })).rules : current;
        if (disposed) return;
        show(reply);
        if (next) {
          ctx.error(undefined);
          done?.();
        }
      } catch (e) {
        if (disposed) return;
        report(e);
        shape = undefined;
        try {
          show((await ctx.call("rules.get", {})).rules);
        } catch {
          show(rules);
        }
      } finally {
        busy--;
      }
    });
    queue = run;
    return run;
  };

  const add = async () => {
    const pattern = field("pattern").value.trim();
    if (!pattern || adding) return;
    const action = field("action").value as BrowserRule["action"];
    const delay = Number(field("delay").value);
    const delayMs = Number.isFinite(delay) ? Math.min(DELAY_MAX, Math.max(0, Math.round(delay))) : 0;
    const rule: BrowserRule = { id: newId(), enabled: true, pattern, action, ...(delayMs ? { delayMs } : {}) };
    if (action === "mock") {
      const status = field("status").value.trim();
      rule.status = status && Number.isInteger(Number(status)) ? Number(status) : 200;
      rule.contentType = field("contentType").value;
      rule.body = field("body").value;
    }
    if (action === "modify") rule.headers = parseHeaders(field("headers").value);

    adding = true;
    paintForm();
    await change(
      (current) => {
        if (current.length >= MAX_RULES) {
          ctx.notice(S.full);
          return undefined;
        }
        return [...current, rule];
      },
      () => {
        field("pattern").value = "";
        ctx.notice(S.added);
      },
    );
    adding = false;
    if (!disposed) paintForm();
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void add();
  });
  form.addEventListener("input", paintForm);
  form.addEventListener("change", paintForm);
  list.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const id = input.closest("tr")?.dataset.id;
    const enabled = input.checked;
    if (id !== undefined) void change((current) => current.map((r) => (r.id === id ? { ...r, enabled } : r)));
  });
  list.addEventListener("click", (e) => {
    const button = (e.target as Element).closest("[data-delete]");
    const id = button?.closest("tr")?.dataset.id;
    if (id !== undefined) void change((current) => current.filter((r) => r.id !== id), () => ctx.notice(S.deleted));
  });
  paintForm();

  const stop = effect(() => {
    ctx.store.activeId.get();
    if (!visible.get()) return;
    void load(false);
    const timer = setInterval(() => void load(true), POLL_MS);
    return () => clearInterval(timer);
  });

  return () => {
    disposed = true;
    stop();
    el.replaceChildren();
  };
};
