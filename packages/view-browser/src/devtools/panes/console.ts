/** The Console pane. Spec: browser.md L320-321. */
import { consoleLog } from "@kedalion/nocturne/devtools-console.js";
import type { BrowserConsoleEntry, BrowserConsoleLevel } from "@kedalion/contract/browser";
import { effect } from "../../../../ui/src/core/signal";
import { consoleStrings as S } from "../../strings/devtools-console";
import { copyText } from "../../toolbar/menu";
import { errorsSinceMark, requestsBefore, type NetMark } from "../netview";
import type { MountPane } from "../types";
import "../../css/devtools-console.css";

const MAX_EVALS = 2000;

type Level = "verbose" | "info" | "warn" | "error";
const MIN_RANK: Record<Level, number> = { verbose: 0, info: 1, warn: 2, error: 3 };
const RANK: Record<BrowserConsoleLevel, number> = { debug: 0, log: 1, info: 1, warn: 2, error: 3 };

interface Row {
  id: number | string;
  l: string;
  t: string;
  src?: string;
  req?: number;
}

/** One prompt entry; it lives in this pane only. */
interface Eval {
  id: number;
  input: string;
  ts: number;
  result?: { ok: boolean; text: string; ts: number };
}

interface LocalRow extends Row {
  ts: number;
  input: boolean;
}

function fileOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split("/").filter(Boolean).pop() || u.host || url;
  } catch {
    return url;
  }
}

const textOf = (e: BrowserConsoleEntry): string => (e.stack && !e.text.includes(e.stack) ? `${e.text}\n${e.stack}` : e.text);

function make<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) e.setAttribute(name, value);
  e.append(...children);
  return e;
}

export const mountConsole: MountPane = (el, dt, visible) => {
  const ctx = dt.browser;
  const { logs } = dt;
  let mark: NetMark | null = null;
  /** Whether the log had entries when it was marked. */
  let markedEntries = false;
  let cleared = false;
  let evals: Eval[] = [];
  let nextEval = 1;
  const history: string[] = [];
  let cursor = -1;
  let stick = true;
  let log: ReturnType<typeof consoleLog>;

  const level = make(
    "select",
    { class: "nc-input", "aria-label": S.level, "data-level": "" },
    make("option", { value: "verbose" }, S.verbose),
    make("option", { value: "info" }, S.info),
    make("option", { value: "warn" }, S.warnings),
    make("option", { value: "error" }, S.errors),
  );
  const filter = make("input", { class: "nc-input", type: "search", placeholder: S.filter, "aria-label": S.filter, spellcheck: "false" });
  const markButton = make("button", { class: "nc-btn", "data-size": "sm", type: "button", title: S.markHint, "data-a": "mark" }, S.mark);
  const since = make("span", { class: "br-dt-since", role: "status" });
  const preserve = make("input", { type: "checkbox", "data-preserve": "" });
  const clearButton = make("button", { class: "nc-btn", "data-size": "sm", type: "button", "data-a": "clear" }, S.clear);
  const scroll = make("div", { class: "nc-devtools-scroll" });
  const message = make("div", { class: "nc-devtools-msg" });
  const prompt = make("textarea", { name: "js", rows: "1", spellcheck: "false", autocomplete: "off", placeholder: S.placeholder, "aria-label": S.prompt });
  const form = make("form", { class: "nc-devtools-prompt br-dt-prompt" }, make("span", { "aria-hidden": "true" }, ">"), prompt);
  el.append(
    make("div", { class: "nc-devtools-bar" }, level, filter, markButton, since, make("label", { class: "nc-check" }, preserve, ` ${S.preserve}`), clearButton),
    scroll,
    form,
  );

  function serverRows(): (Row & { ts: number })[] {
    const min = MIN_RANK[level.value as Level] ?? 0;
    const needle = filter.value.trim().toLowerCase();
    const network = logs.network.get();
    return logs.console
      .get()
      .filter((e) => RANK[e.level] >= min && (!needle || e.text.toLowerCase().includes(needle)))
      .map((e) => {
        const row: Row & { ts: number } = { id: e.id, l: e.level, t: textOf(e), ts: e.ts };
        if (e.source) row.src = `${fileOf(e.source.url)}:${e.source.line}`;
        const near = e.level === "error" ? requestsBefore(network, e.ts).length : 0;
        if (near) row.req = near;
        return row;
      });
  }

  function localRows(): LocalRow[] {
    const rows: LocalRow[] = [];
    for (const x of evals) {
      rows.push({ id: `in-${x.id}`, l: "info", t: `> ${x.input}`, ts: x.ts, input: true });
      const r = x.result;
      if (r) rows.push({ id: `out-${x.id}`, l: r.ok ? "info" : "error", t: r.ok ? `< ${r.text}` : r.text, ts: r.ts, input: false });
    }
    return rows.sort((a, b) => a.ts - b.ts);
  }

  /** Prompt rows go between the messages by time; the filters do not apply to them. */
  function rows(): Row[] {
    const local = localRows();
    const out: Row[] = [];
    let i = 0;
    for (const m of serverRows()) {
      for (let x = local[i]; x && (x.ts < m.ts || (x.ts === m.ts && x.input)); x = local[++i]) out.push(x);
      out.push(m);
    }
    out.push(...local.slice(i));
    return out;
  }

  function render(): void {
    const list = rows();
    log.set(list);
    if (list.length) message.remove();
    else {
      message.textContent = logs.console.get().length ? S.noMatch : S.empty;
      scroll.append(message);
    }
    since.textContent = mark ? S.errorsSinceMark(errorsSinceMark(logs.console.get(), mark)) : "";
    if (stick) scroll.scrollTop = scroll.scrollHeight;
  }

  function copy(row: Row): void {
    copyText(row.t).then(
      () => ctx.notice(S.copied),
      () => ctx.error(S.copyFailed),
    );
  }

  /** The source is a button only with the frontend, and the log takes that once, so it is built again. */
  function build(frontend: boolean): void {
    scroll.replaceChildren(make("ul", { class: "nc-devtools-log" }));
    log = consoleLog(scroll, { onCopy: copy, onSource: frontend ? () => dt.show("sources") : undefined });
    render();
  }

  function setMark(next: NetMark | null): void {
    mark = next;
    markedEntries = next !== null && logs.console.get().length > 0;
    cleared = false;
  }

  function forget(): void {
    evals = [];
    setMark(null);
  }

  async function run(): Promise<void> {
    const input = prompt.value.trim();
    const tab = ctx.store.activeId.get();
    if (!input || tab === undefined) return;
    history.push(input);
    cursor = -1;
    prompt.value = "";
    const entry: Eval = { id: nextEval++, input, ts: Date.now() };
    evals = [...evals, entry].slice(-MAX_EVALS);
    stick = true;
    render();
    let ok = false;
    let text: string;
    try {
      const reply = await ctx.call("eval", { tab, expression: input });
      ok = reply.ok;
      text = reply.text;
    } catch (e) {
      text = e instanceof Error && e.message ? e.message : S.evalFailed;
    }
    // Gone with Clear or a tab change.
    if (!evals.includes(entry)) return;
    entry.result = { ok, text, ts: Date.now() };
    render();
  }

  function recall(delta: number): void {
    if (!history.length) return;
    const next = cursor === -1 ? (delta < 0 ? history.length - 1 : -1) : cursor + delta;
    if (next < 0 || next >= history.length) {
      cursor = -1;
      prompt.value = "";
      return;
    }
    cursor = next;
    prompt.value = history[next]!;
  }

  level.addEventListener("change", () => render());
  filter.addEventListener("input", () => render());
  markButton.addEventListener("click", () => {
    const network = logs.network.get();
    setMark({ id: network[network.length - 1]?.id ?? 0, ts: Date.now() });
    ctx.notice(S.marked);
    render();
  });
  preserve.addEventListener("change", () => {
    const wanted = preserve.checked;
    // The box shows what the server says.
    preserve.checked = logs.preserve.get();
    void logs.setPreserve(wanted);
  });
  clearButton.addEventListener("click", () => {
    forget();
    render();
    void logs.clear("console");
  });
  scroll.addEventListener("scroll", () => {
    stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 24;
  });
  form.addEventListener("submit", (ev) => ev.preventDefault());
  prompt.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      void run();
    } else if (ev.key === "ArrowUp" && prompt.selectionStart === 0) {
      ev.preventDefault();
      recall(-1);
    } else if (ev.key === "ArrowDown" && prompt.selectionEnd === prompt.value.length && cursor !== -1) {
      ev.preventDefault();
      recall(1);
    }
  });

  build(dt.frontend.get());

  const offs = [
    dt.frontend.subscribe(build),
    ctx.store.activeId.subscribe(() => {
      forget();
      render();
    }),
    ctx.store.on("logsCleared", (m) => {
      if (m.kind === "console" && m.tab === ctx.store.activeId.get()) cleared = true;
    }),
    // A log sent again also starts with `logsCleared`, but still holds the entries from before the mark.
    logs.console.subscribe((entries) => {
      if (!cleared) return;
      cleared = false;
      if (mark && (markedEntries || !entries.length) && !entries.some((e) => e.ts < mark!.ts)) {
        setMark(null);
        since.textContent = "";
      }
    }),
    effect(() => {
      preserve.checked = logs.preserve.get();
    }),
    effect(() => {
      if (!visible.get()) return;
      logs.console.get();
      logs.network.get();
      render();
    }),
  ];

  return () => {
    evals = [];
    for (const off of offs) off();
    el.replaceChildren();
  };
};
