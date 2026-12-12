import { activityBoard, activityFeed, pulseArea } from "@kedalion/nocturne/activity-graph.js";
import { effect } from "../../../ui/src/core/signal";
import { onTopic as socketOnTopic } from "../../../ui/src/core/socket";
import type { AgentsCtx, InsightTab } from "../ctx";
import { activityStrings as S } from "../strings/activity";
import { requestReveal } from "../trajectory";
import "../css/activity.css";
import { asSteps, areasOf, boardOf, legsOf, freshPulses, summaryOf, type Board, type Step, type Summary } from "./model";

export * from "./model";

export const PULSE_MS = 900;
export const RING_MS = 3000;
const TICK_MS = 1000;

type View = "none" | "unavailable" | "loading" | "error" | "empty" | "data";

export interface ActivityOptions {
  ctx: AgentsCtx;
  sessionId: string;
  /** Test seam; default is the socket `onTopic`. */
  onTopic?: (name: string, fn: (data: unknown) => void) => () => void;
  now?: () => number;
}

export interface ActivityHandle {
  destroy(): void;
  ready: Promise<void>;
}

const errorCursor = new Map<string, number>();

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const hhmm = (ts: number | undefined): string => (ts === undefined ? "" : new Date(ts).toTimeString().slice(0, 5));

const STATUS: Record<string, string> = { running: "Working", stopped: "Stopped", external: "External" };

export function mountActivity(el: HTMLElement, opts: ActivityOptions): ActivityHandle {
  const { ctx, sessionId } = opts;
  const subscribe = opts.onTopic ?? socketOnTopic;
  const clock = opts.now ?? Date.now;

  let view: View = sessionId ? "loading" : "none";
  let steps: Step[] = [];
  let infos: never[] = [];
  let board: Board | undefined;
  let freshId: number | undefined;
  let compare: { id: string; name: string; status: string; summary: Summary } | null = null;
  let seen = -1;
  let wasLive = false;
  let ringTimer: ReturnType<typeof setTimeout> | undefined;
  let tick: ReturnType<typeof setInterval> | undefined;
  let gone = false;

  const root = h("div", "ac");
  const bar = h("div", "ac-bar");
  const chip = h("button", "nc-btn");
  chip.type = "button";
  chip.dataset.size = "sm";
  chip.dataset.variant = "quiet";
  chip.title = S.errorsTip;
  chip.hidden = true;
  const badge = h("span", "nc-badge");
  badge.dataset.variant = "quiet";
  bar.append(chip, badge);
  const state = h("div", "ac-state");
  state.hidden = true;
  const wrap = h("div", "nc-activity ac-wrap");
  const boardBox = h("div", "nc-activity-board");
  const cap = h("p", "nc-activity-cap");
  const svg = h("div", "nc-activity-svg");
  boardBox.append(cap, svg);
  const side = h("aside", "nc-activity-side");
  side.setAttribute("aria-label", S.feedLabel);
  const head = h("h3", "nc-label ac-sidehead", S.recent);
  const cmpBtn = h("button", "nc-btn", S.compare);
  cmpBtn.type = "button";
  cmpBtn.dataset.size = "sm";
  cmpBtn.dataset.variant = "quiet";
  head.append(cmpBtn);
  const feed = h("ul", "nc-activity-feed");
  feed.setAttribute("aria-label", S.feedLabel);
  const legend = h("div", "nc-activity-legend");
  for (const [a, b] of S.legend) {
    const row = h("div");
    row.append(h("span", "", a), h("span", "", b));
    legend.append(row);
  }
  side.append(head, feed, legend);
  wrap.append(boardBox, side);
  const menu = h("div", "ac-menu");
  menu.hidden = true;
  const cmp = h("div", "ac-cmp");
  cmp.hidden = true;
  root.append(bar, state, wrap, menu, cmp);
  el.append(root);

  const session = () => ctx.store.sessions.get().find((s) => (s as { id: string }).id === sessionId) as { status?: string; lifecycle?: string; name?: string } | undefined;
  const isLive = () => ctx.store.status.get()[sessionId] === "running" || session()?.status === "running";

  function showState(kind: View): void {
    const box = state;
    box.textContent = "";
    if (kind === "data") {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const msg = kind === "none" ? S.none : kind === "unavailable" ? S.unavailable : kind === "empty" ? S.empty : "";
    if (kind === "loading") {
      box.className = "ac-state nc-empty";
      box.setAttribute("role", "status");
      const spin = h("span", "nc-spin");
      spin.dataset.size = "lg";
      box.append(spin, h("span", "nc-sr", S.loading));
    } else if (kind === "error") {
      box.className = "ac-state nc-error";
      box.setAttribute("role", "alert");
      const text = h("div", "nc-error-text");
      text.append(h("strong", "", S.errorTitle), h("span", "", S.errorText));
      const retry = h("button", "nc-btn", S.retry);
      retry.type = "button";
      retry.dataset.size = "sm";
      retry.dataset.act = "retry";
      const act = h("div", "nc-error-act");
      act.append(retry);
      box.append(text, act);
    } else {
      box.className = "ac-state nc-empty";
      box.removeAttribute("role");
      box.append(h("p", "", msg));
    }
  }

  function renderBoard(): void {
    const b = (board = boardOf(steps, clock(), isLive(), infos));
    const ctxPct = Math.round(b.context ?? 0);
    activityBoard(svg, {
      areas: areasOf(b, (id) => S.areas[id] ?? id),
      legs: legsOf(b.route),
      ctx: ctxPct,
      models: b.models,
      running: isLive(),
      lastArea: b.lastArea,
    });
    cap.textContent = "";
    const n = h("span", "", S.summary(steps.length, b.tools, b.errors));
    const c = h("span");
    const key = h("i", "nc-activity-key");
    key.dataset.k = "ctx";
    c.append(key, h("b", "", S.context(ctxPct)));
    cap.append(n, c, h("span", "", S.spokeKey), h("span", "", S.routeKey));
    if (isLive()) {
      const live = h("span", "nc-badge", S.following);
      live.dataset.variant = "quiet";
      cap.append(live);
    }
    activityFeed(
      feed,
      b.feed.map((r) => ({ id: r.i, tool: r.tool, label: r.more > 0 ? `${r.label} +${r.more}` : r.label, at: hhmm(r.ts), error: r.status === "err" })),
      freshId,
    );
    feed.querySelectorAll("li").forEach((li, k) => {
      const r = b.feed[k];
      if (r) {
        li.dataset.i = String(r.i);
        li.dataset.area = r.area;
        li.title = S.openStep(r.i + 1);
      }
    });
    chip.hidden = b.errors === 0;
    chip.textContent = "";
    const dot = h("span", "nc-dot nc-tone-crit");
    chip.append(dot, S.errors(b.errors));
    const m = (svg.querySelector(".nc-activity-models") as HTMLElement | null) ?? undefined;
    if (m && ringTimer === undefined && !isLive()) m.removeAttribute("data-running");
  }

  function render(): void {
    const sess = session();
    if (!sessionId) view = "none";
    else if (sess?.lifecycle === "starting") view = "unavailable";
    else if (view === "none" || view === "unavailable") view = "loading";
    const st = isLive() ? "running" : (sess?.status ?? "stopped");
    badge.textContent = STATUS[st] ?? String(st);
    badge.dataset.variant = st === "running" ? "live" : "quiet";
    bar.hidden = view !== "data" && view !== "empty";
    showState(view);
    wrap.hidden = view !== "data" || compare !== null;
    cmp.hidden = compare === null || view !== "data";
    cmpBtn.textContent = compare ? S.closeCompare : S.compare;
    if (view === "data") {
      renderBoard();
      if (compare) renderCompare();
    }
    syncTick();
  }

  function syncTick(): void {
    const moving = view === "data" && !!board && (board.route.some((l) => l.opacity < 1) || Object.values(board.stations).some((s) => s.running > 0)) && isLive();
    if (moving && !tick) tick = setInterval(() => !gone && view === "data" && (renderBoard(), syncTick()), TICK_MS);
    else if (!moving && tick) {
      clearInterval(tick);
      tick = undefined;
    }
  }

  function setSteps(next: Step[], subs: never[]): void {
    const prev = seen;
    steps = next;
    infos = subs;
    seen = next.length;
    view = next.length ? "data" : "empty";
    freshId = undefined;
    const born = prev < 0 ? [] : freshPulses(next, prev);
    if (prev >= 0 && next.length > prev) freshId = next.length - 1;
    render();
    if (view !== "data") return;
    for (const p of born) pulseArea(svg, p.area, p.error);
    if (prev >= 0 && next.slice(prev).some((s) => s.modelFrom)) {
      svg.querySelector(".nc-activity-models")?.setAttribute("data-running", "");
      if (ringTimer) clearTimeout(ringTimer);
      ringTimer = setTimeout(() => {
        ringTimer = undefined;
        if (!isLive()) svg.querySelector(".nc-activity-models")?.removeAttribute("data-running");
      }, RING_MS);
    }
  }

  async function load(): Promise<void> {
    if (!sessionId) return;
    view = "loading";
    render();
    try {
      const r = await ctx.call("trace", { sessionId });
      if (gone) return;
      if (!("steps" in r)) {
        view = "error";
        render();
        return;
      }
      seen = -1;
      setSteps(asSteps(r.steps), (r.subagents ?? []) as never[]);
    } catch {
      if (gone) return;
      view = "error";
      render();
    }
  }

  const offTopic = sessionId
    ? subscribe(`agents.trace.${sessionId}`, (data) => {
        const t = data as { steps?: unknown };
        if (!t || !Array.isArray(t.steps)) return;
        setSteps(asSteps(t.steps as never), ((data as { subagents?: unknown[] }).subagents ?? infos) as never[]);
      })
    : () => {};

  const stop = effect(() => {
    ctx.store.sessions.get();
    ctx.store.status.get();
    const live = isLive();
    const ended = wasLive && !live;
    wasLive = live;
    if (view === "data") render();
    if (ended) svg.querySelector(".nc-activity-models")?.removeAttribute("data-running");
  });

  function openTrajectory(toolUseId?: string, ts?: number): void {
    if (toolUseId || ts !== undefined) requestReveal({ sessionId, ...(toolUseId ? { toolUseId } : {}), ...(ts !== undefined ? { ts } : {}) });
    ctx.open({ kind: "insight", tab: "trajectory", sessionId });
  }

  function jumpError(): void {
    const errs = steps.filter((s) => s.kind === "tool" && s.error).reverse();
    if (!errs.length) return;
    const n = (errorCursor.get(sessionId) ?? 0) % errs.length;
    errorCursor.set(sessionId, n + 1);
    const s = errs[n]!;
    openTrajectory(s.toolUseId, s.ts);
  }

  function closeCompare(): void {
    compare = null;
    menu.hidden = true;
    render();
  }

  function renderCompare(): void {
    cmp.textContent = "";
    if (!compare) return;
    const own = summaryOf(steps);
    const grid = h("div", "ac-cmpgrid");
    grid.append(column(session()?.name ?? sessionId, STATUS[isLive() ? "running" : (session()?.status ?? "stopped")] ?? "", own, true), column(compare.name, compare.status, compare.summary, false));
    cmp.append(grid);
  }

  function column(name: string, status: string, sum: Summary, own: boolean): HTMLElement {
    const art = h("article", "ac-hub");
    const title = h("h3", "", name);
    if (own) {
      const b = h("span", "nc-badge", S.thisSession);
      b.dataset.variant = "quiet";
      title.append(" ", b);
    }
    const dl = h("dl", "nc-stats");
    const items: [string, string][] = [
      [S.stats.status, status],
      [S.stats.steps, String(sum.steps)],
      [S.stats.tools, String(sum.tools)],
      [S.stats.errors, String(sum.errors)],
      [S.stats.context, `${sum.context}%`],
      [S.stats.running, S.minutes(sum.minutes)],
    ];
    for (const [k, v] of items) {
      const d = h("div", "nc-stat");
      d.append(h("dt", "nc-label", k), h("dd", "nc-stat-value", v));
      dl.append(d);
    }
    const max = Math.max(1, ...Object.values(sum.areas));
    art.append(title, dl, h("h4", "nc-label", S.callsPerArea));
    for (const [a, n] of Object.entries(sum.areas)) {
      const row = h("div", "ac-areabar");
      row.dataset.area = a;
      const fill = h("i");
      fill.style.width = `${Math.round((n / max) * 100)}%`;
      row.append(h("span", "", S.areas[a] ?? a), fill, h("small", "", String(n)));
      art.append(row);
    }
    art.append(h("h4", "nc-label", S.lastSteps));
    const ul = h("ul", "ac-last");
    for (const l of sum.last) ul.append(h("li", "nc-trunc", l));
    art.append(ul);
    return art;
  }

  function openMenu(): void {
    menu.textContent = "";
    menu.append(h("span", "nc-label", S.compareWith));
    const others = ctx.store.sessions.get().filter((s) => (s as { id: string }).id !== sessionId) as { id: string; name?: string; status?: string }[];
    if (!others.length) menu.append(h("span", "ac-none", S.noOthers));
    for (const o of others) {
      const b = h("button", "nc-menu-item", o.name ?? o.id);
      b.type = "button";
      b.dataset.cmp = o.id;
      b.dataset.status = STATUS[o.status ?? "stopped"] ?? "";
      menu.append(b);
    }
    menu.hidden = false;
  }

  async function pick(id: string): Promise<void> {
    menu.hidden = true;
    const o = ctx.store.sessions.get().find((s) => (s as { id: string }).id === id) as { name?: string; status?: string } | undefined;
    try {
      const r = await ctx.call("trace", { sessionId: id });
      if (gone || !("steps" in r)) return;
      compare = { id, name: o?.name ?? id, status: STATUS[o?.status ?? "stopped"] ?? "", summary: summaryOf(asSteps(r.steps)) };
      render();
    } catch {
      /* the comparison stays closed */
    }
  }

  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const m = t.closest<HTMLElement>("[data-cmp]");
    if (m) return void pick(m.dataset.cmp!);
    if (t.closest("[data-act=retry]")) return void load();
    const li = t.closest<HTMLElement>(".nc-activity-feed li");
    if (li) {
      const s = steps[Number(li.dataset.i)];
      return openTrajectory(s?.toolUseId, s?.ts);
    }
    if (t.closest("button") === chip) return jumpError();
    if (t.closest("button") === cmpBtn) {
      if (compare) closeCompare();
      else if (menu.hidden) openMenu();
      else menu.hidden = true;
    }
  });
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && (compare || !menu.hidden)) {
      e.stopPropagation();
      closeCompare();
    }
  };
  root.addEventListener("keydown", onKey);

  render();
  const ready = load();

  return {
    ready,
    destroy() {
      gone = true;
      offTopic();
      stop();
      if (tick) clearInterval(tick);
      if (ringTimer) clearTimeout(ringTimer);
      root.remove();
    },
  };
}

export const activityTab: InsightTab = {
  id: "activity",
  title: S.title,
  mount(el, ctx, sessionId) {
    const handle = mountActivity(el, { ctx, sessionId });
    return () => handle.destroy();
  },
};
