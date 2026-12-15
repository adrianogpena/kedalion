/** A log file followed live on `nc-log`: level filter, query filter, 200,000 lines (explorer.md L246-251). */
import { setBanners } from "@kedalion/nocturne/banner.js";
import { filterChips } from "@kedalion/nocturne/chips.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import "@kedalion/nocturne/log-viewer.js";
import { activeTab } from "../model/layout";
import { explorerLogStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

export const MAX_LINES = 200_000;
export const POLL_MS = 1000;

export type LevelGroup = "error" | "warn" | "info" | "debug";
export interface LogLine {
  n: number;
  text: string;
  level: string;
  own: boolean;
  partial?: boolean;
}
export interface Query {
  text: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

const WORD = /\b(FATAL|SEVERE|ERROR|ERR|WARNING|WARN|INFO|DEBUG|FINEST|FINER|FINE|TRACE)\b/;
const KEYED = /\blevel=(\w+)|"level":\s*"(\w+)"/i;

export function ownLevel(text: string): string | undefined {
  const word = WORD.exec(text)?.[1];
  if (word) return word;
  const keyed = KEYED.exec(text);
  return (keyed?.[1] ?? keyed?.[2])?.toUpperCase();
}

export function levelGroup(level: string): LevelGroup {
  if (/^(FATAL|SEVERE|ERR|PANIC|CRIT)/.test(level)) return "error";
  if (level.startsWith("WARN")) return "warn";
  return /^(DEBUG|TRACE|FINE)/.test(level) ? "debug" : "info";
}

/** `text` holds whole lines; `partial` is the unfinished one after them. A line without a level takes the previous one's. */
export function parseLines(text: string, partial: string | undefined, level: string, n: number): LogLine[] {
  const raw = text.split("\n");
  if (raw.at(-1) === "") raw.pop();
  const whole = raw.length;
  if (partial !== undefined) raw.push(partial);
  return raw.map((line, i) => {
    const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
    const own = ownLevel(clean);
    if (own) level = own;
    return { n: n + i, text: clean, level, own: !!own, ...(i >= whole && { partial: true }) };
  });
}

/** The same matching as the marks of `nc-log`; null for no query or a broken expression. */
export function queryRegex(q: Query): { re: RegExp | null; invalid: boolean } {
  if (!q.text) return { re: null, invalid: false };
  let source = q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (q.wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  try {
    return { re: new RegExp(source, q.caseSensitive ? "u" : "iu"), invalid: false };
  } catch {
    return { re: null, invalid: true };
  }
}

const TOGGLES = [
  ["caseSensitive", "case", S.matchCase],
  ["wholeWord", "whole-word", S.wholeWord],
  ["regex", "regex", S.regex],
] as const;

export const logViewer: Viewer = async (ctx) => {
  const { deps, workspace } = ctx.state;
  const read = (from?: number) => deps.call("files.tail", { root: ctx.ref.project, path: ctx.ref.path, ...(from !== undefined && { from }) });
  const first = await read();
  if (ctx.signal.aborted) return;

  const doc = ctx.host.ownerDocument;
  render(
    ctx.host,
    html`<div class="ex-toolbar ex-log-bar"><button type="button" class="nc-btn" data-size="sm" data-act="reload"><svg class="nc-icon" aria-hidden="true"><use href="#i-refresh"/></svg>${S.reload}</button><label class="nc-check"><input type="checkbox" data-follow checked> ${S.follow}</label><div data-levels></div><span class="ex-grow"></span><div class="nc-input-wrap"><input class="nc-input" type="search" placeholder="${S.search}" aria-label="${S.search}"></div>${TOGGLES.map(
      ([key, icon, label]) => html`<button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-icon data-toggle="${key}" aria-pressed="false" aria-label="${label}" title="${label}"><svg class="nc-icon" aria-hidden="true"><use href="#i-${icon}"/></svg></button>`,
    )}</div><div class="ex-banners" tabindex="-1"></div><nc-log follow label="${S.label}" empty="${S.empty}"></nc-log>`,
  );
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => ctx.host.querySelector<T>(selector)!;
  const log = $("nc-log") as HTMLElement & {
    follow: boolean;
    body: HTMLElement;
    set(lines: LogLine[]): void;
    add(lines: LogLine[]): void;
    next(): void;
    previous(): void;
    query: Query | string;
  };
  const input = $<HTMLInputElement>("input[type=search]");
  const followBox = $<HTMLInputElement>("input[data-follow]");
  const banners = $(".ex-banners");

  let lines: LogLine[] = [];
  let counts: Record<LevelGroup, number> = { error: 0, warn: 0, info: 0, debug: 0 };
  let level: LevelGroup | "all" = "all";
  const query: Query = { text: "", caseSensitive: false, wholeWord: false, regex: false };
  let re: RegExp | null = null;
  /** Where the next read starts; undefined reads the end of the file again. */
  let offset: number | undefined;
  /** The line number of the oldest line `nc-log` was given. */
  let shownFrom: number | undefined;
  let rotated = false;
  let failure: string | undefined;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const filtering = () => level !== "all" || !!re;
  const matches = (l: LogLine) => (level === "all" || levelGroup(l.level) === level) && (!re || re.test(l.text));

  const chips = filterChips($("[data-levels]"), {
    label: S.levels,
    value: "all",
    options: (["all", "error", "warn", "info", "debug"] as const).map((v) => ({ v, label: S[v], count: 0 })),
    onChange: (value: LevelGroup | "all") => {
      level = value;
      redraw();
    },
  });

  function drawBanners(): void {
    setBanners(
      banners,
      [
        rotated && { key: "rotated", tone: "info", title: "", text: S.rotated, actions: [{ id: "ok", label: "Dismiss" }] },
        failure !== undefined && { key: "error", tone: "crit", title: "", text: failure },
      ],
      () => {
        rotated = false;
        drawBanners();
      },
    );
  }

  function count(): void {
    chips.counts({ all: lines.length, ...counts });
  }

  function redraw(): void {
    const shown = filtering() ? lines.filter(matches) : lines;
    shownFrom = shown[0]?.n;
    log.set(shown);
    count();
  }

  function clear(): void {
    lines = [];
    counts = { error: 0, warn: 0, info: 0, debug: 0 };
    redraw();
  }

  function push(text: string, partial: string | undefined): void {
    const hadPartial = !!lines.at(-1)?.partial;
    if (hadPartial) counts[levelGroup(lines.pop()!.level)]--;
    const last = lines.at(-1);
    const fresh = parseLines(text, partial, last?.level ?? "INFO", (last?.n ?? 0) + 1);
    for (const l of fresh) {
      lines.push(l);
      counts[levelGroup(l.level)]++;
    }
    const over = lines.length - MAX_LINES;
    if (over > 0) for (const l of lines.splice(0, over)) counts[levelGroup(l.level)]--;
    // `nc-log` drops the oldest and the partial line itself; a filtered list may need both done for it.
    const stale = filtering() && (hadPartial || (log.follow && shownFrom !== undefined && shownFrom < (lines[0]?.n ?? 0)));
    if (stale) return redraw();
    const add = filtering() ? fresh.filter(matches) : fresh;
    shownFrom ??= add[0]?.n;
    log.add(add);
    count();
  }

  let partialSeen: string | undefined;
  function take(chunk: Awaited<ReturnType<typeof read>>): void {
    if (chunk.reset) {
      clear();
      offset = 0;
      partialSeen = undefined;
      rotated = true;
      return;
    }
    const changed = chunk.to !== chunk.from || chunk.partial !== partialSeen;
    offset = chunk.to;
    partialSeen = chunk.partial;
    if (changed) push(chunk.text, chunk.partial);
  }

  /** Reads until the end of the file, unless a reload or a later poll took over. */
  async function poll(): Promise<void> {
    clearTimeout(timer);
    const mine = ++generation;
    try {
      for (;;) {
        const chunk = await read(offset);
        if (mine !== generation || ctx.signal.aborted) return;
        take(chunk);
        if (!chunk.reset && (chunk.to >= chunk.size || chunk.to <= chunk.from)) break;
      }
      failure = undefined;
    } catch (e) {
      if (mine !== generation || ctx.signal.aborted) return;
      failure = (e as Error).message;
    }
    drawBanners();
    schedule();
  }

  function schedule(): void {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const active = activeTab(workspace.layout.get()).id === ctx.tabId;
      if (active && doc.visibilityState !== "hidden") void poll();
      else schedule();
    }, POLL_MS);
  }

  function search(): void {
    const found = queryRegex(query);
    re = found.re;
    input.setAttribute("aria-invalid", String(found.invalid));
    log.query = { ...query };
    redraw();
  }

  $("[data-act=reload]").addEventListener("click", () => {
    offset = undefined;
    partialSeen = undefined;
    rotated = false;
    clear();
    void poll();
  });
  followBox.addEventListener("change", () => (log.follow = followBox.checked));
  log.addEventListener("nc-log-follow", (e) => (followBox.checked = (e as CustomEvent<{ follow: boolean }>).detail.follow));
  input.addEventListener("input", () => {
    query.text = input.value;
    search();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (e.shiftKey) log.previous();
    else log.next();
  });
  for (const button of ctx.host.querySelectorAll<HTMLElement>("button[data-toggle]")) {
    button.addEventListener("click", () => {
      const key = button.dataset.toggle as Exclude<keyof Query, "text">;
      query[key] = !query[key];
      button.setAttribute("aria-pressed", String(query[key]));
      search();
    });
  }
  const onKey = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return;
    e.preventDefault();
    e.stopPropagation();
    input.focus();
    input.select();
  };
  ctx.host.addEventListener("keydown", onKey);

  take(first);
  schedule();

  return {
    focus: () => log.body.focus(),
    destroy() {
      generation++;
      clearTimeout(timer);
      ctx.host.removeEventListener("keydown", onKey);
    },
  };
};
