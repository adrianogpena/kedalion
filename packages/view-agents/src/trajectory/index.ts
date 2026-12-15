import type { SubagentInfo, TraceFilesReply, TraceReply } from "@kedalion/contract/agents";
import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import { onTopic as socketOnTopic } from "../../../ui/src/core/socket";
import type { AgentsCtx, InsightTab } from "../ctx";
import { agentsTrajectoryStrings as S } from "@kedalion/strings";
import "../css/trajectory.css";
import { button, h, icon, setKids } from "./dom";
import { filesView, type FilesView } from "./files";
import {
  type Entry,
  type Filters,
  type Step,
  agentLinks,
  agentName,
  applyFilters,
  areaOf,
  durationBars,
  entriesOf,
  filtersActive,
  findFrom,
  fmtClock,
  fmtDelta,
  fmtDuration,
  fmtTokens,
  foldEntries,
  groupRows,
  infoOf,
  isError,
  isHiddenThinking,
  isIncoming,
  isMcp,
  isPrompt,
  kindName,
  lineDiff,
  noFilters,
  requestOf,
  resultTokens,
  serverNames,
  serverShort,
  stepMarkdown,
  toolNames,
} from "./model";
import { agentsView, promptsView, statsView } from "./views";

export * from "./model";
export { filesView } from "./files";
export { agentsView, promptsView, statsView } from "./views";

type View = "none" | "loading" | "error" | "empty" | "data";
type Tab = "steps" | "prompts" | "files" | "agents" | "stats";
const TABS: Tab[] = ["steps", "prompts", "files", "agents", "stats"];

/** "Show in transcript" hand-off: the pane (g7) takes it after `ctx.open({kind: "session"})` and calls the transcript's `reveal`. */
export interface RevealRequest {
  sessionId: string;
  toolUseId?: string;
  ts?: number;
}
const pending = new Map<string, RevealRequest>();
export const requestReveal = (r: RevealRequest): void => void pending.set(r.sessionId, r);
export function takeReveal(sessionId: string): RevealRequest | undefined {
  const r = pending.get(sessionId);
  pending.delete(sessionId);
  return r;
}

export interface TrajectoryOptions {
  ctx: AgentsCtx;
  /** Empty: no session selected. */
  sessionId: string;
  /** Test seam; default is the socket `onTopic`. */
  onTopic?: (name: string, fn: (data: unknown) => void) => () => void;
  /** Loads the image of a screenshot step as an image URL; default: `trace.shot`. */
  loadShot?: (sessionId: string, step: Step, agent?: { agentId: string; runId?: string }) => Promise<string>;
  /** Test seam: diff factory of the Files tab. */
  diff?: Parameters<typeof filesView>[0]["diff"];
}

export interface TrajectoryHandle {
  destroy(): void;
  /** Resolves when the first load finished (or failed). */
  ready: Promise<void>;
  /** Picks the step at position `i` of the shown trace. */
  pick(i: number): void;
}

const LIVE = new Set(["running", "needs-you", "idle", "starting", "error", "done"]);

function sessionRow(ctx: AgentsCtx, id: string): Record<string, unknown> | undefined {
  return ctx.store?.sessions?.get?.().find((s) => (s as { id: string }).id === id) as Record<string, unknown> | undefined;
}

export function mountTrajectory(el: HTMLElement, opts: TrajectoryOptions): TrajectoryHandle {
  const { ctx, sessionId } = opts;
  const subscribe = opts.onTopic ?? socketOnTopic;

  let view: View = sessionId ? "loading" : "none";
  let steps: Step[] = [];
  let subagents: SubagentInfo[] = [];
  let agent: SubagentInfo | null = null;
  let agentSteps: Step[] = [];
  let tab: Tab = "steps";
  let filters: Filters = noFilters();
  let fold = false;
  let pick: number | null = null;
  let unseen = 0;
  let fileInfo: TraceFilesReply | undefined;
  let filesLoaded = false;
  let revealFile: string | undefined;
  let files: FilesView | undefined;
  let gone = false;
  let menu: HTMLElement | undefined;
  const open = new Set<number>();
  const shots = new Map<number, { state: "loading" | "failed" | "ready"; url?: string }>();

  const row = () => sessionRow(ctx, sessionId);
  const status = () => (row()?.status as string | undefined) ?? "stopped";
  const running = () => status() === "running";
  const isLive = () => LIVE.has(status());
  const external = () => row()?.foreign === true;
  const current = (): Step[] => (agent ? agentSteps : steps);

  const root = h("section", { class: "tj", "aria-label": S.trajectory });
  const sub = h("div", { class: "tj-sub" });
  const agentBar = h("div", { class: "tj-bar tj-agentbar", hidden: true });
  const stateBox = h("div", { class: "tj-body", hidden: true });
  const other = h("div", { class: "tj-body", hidden: true });
  const stepsBox = h("div", { class: "tj-traj", hidden: true });
  root.append(sub, agentBar, stateBox, other, stepsBox);
  el.append(root);

  // ----- steps pane skeleton -----
  const strip = h("div", { class: "tj-strip", "aria-label": S.timeline });
  const legend = h("div", { class: "tj-legend", "aria-label": S.legend });
  const search = h("input", { class: "nc-input", type: "search", placeholder: S.searchSteps, "aria-label": S.searchSteps });
  const filterBtn = h("button", { class: "nc-btn", type: "button", "data-variant": "quiet", "data-icon": true, title: S.filter, "aria-label": S.filter }, icon("filter"));
  const filterMenu = h("div", { class: "nc-menu tj-filtermenu", popover: "auto" });
  filterBtn.addEventListener("click", () => {
    if (filterMenu.matches(":popover-open")) filterMenu.hidePopover?.();
    else filterMenu.showPopover?.();
  });
  const counter = h("span", { class: "nc-num tj-count" });
  const resetBtn = button(S.reset, { "data-variant": "quiet", hidden: true });
  const newestBtn = button("", { hidden: true });
  const list = h("ul", { class: "tj-list" });
  const detailBox = h("div", { class: "tj-detail", tabindex: -1 });
  stepsBox.append(
    h(
      "div",
      { class: "tj-steps" },
      h("div", { class: "tj-stools" }, strip, legend, h("div", { class: "tj-search" }, search, filterBtn), filterMenu, h("div", { class: "tj-countline" }, counter, resetBtn, newestBtn)),
      list,
    ),
    detailBox,
  );

  // ----- data -----
  const shown = (): Entry[] => applyFilters(entriesOf(current()), filters);

  function setSteps(next: Step[]): void {
    const was = steps.length;
    const wasNewest = pick !== null && pick === (shown().at(-1)?.i ?? -1);
    steps = next;
    if (agent) return;
    const added = Math.max(0, next.length - was);
    if (pick === null || wasNewest) pick = null;
    else if (added) unseen += added;
  }

  async function loadMain(): Promise<void> {
    try {
      const r = await ctx.call("trace", { sessionId });
      if (gone) return;
      if ("ok" in r && r.ok === false) throw new Error("unknown session");
      const t = r as TraceReply;
      subagents = t.subagents ?? [];
      steps = t.steps;
      view = steps.length ? "data" : "empty";
    } catch {
      if (gone) return;
      view = "error";
    }
    render();
  }

  async function loadAgent(): Promise<void> {
    if (!agent) return;
    const a = agent;
    try {
      const r = await ctx.call("trace.agent", { sessionId, agentId: a.agentId, ...(a.runId ? { runId: a.runId } : {}) });
      if (gone || agent !== a) return;
      if ("ok" in r && r.ok === false) throw new Error("unknown");
      agentSteps = (r as TraceReply).steps;
    } catch {
      if (gone || agent !== a) return;
      agentSteps = [];
    }
    render();
  }

  async function loadFiles(): Promise<void> {
    filesLoaded = true;
    try {
      const r = await ctx.call("trace.files", { sessionId });
      if (gone) return;
      fileInfo = "ok" in r && r.ok === false ? undefined : (r as TraceFilesReply);
    } catch {
      fileInfo = undefined;
    }
    if (tab === "files" && !gone) render();
  }

  let unsub: (() => void) | undefined;
  if (sessionId && String(row()?.lifecycle ?? "") !== "starting") {
    unsub = subscribe(`agents.trace.${sessionId}`, (data) => {
      if (gone || !data || typeof data !== "object") return;
      const t = data as TraceReply;
      if (!Array.isArray(t.steps)) return;
      subagents = t.subagents ?? subagents;
      setSteps(t.steps);
      if (view === "loading" || view === "empty" || view === "error") view = steps.length ? "data" : "empty";
      if (agent) void loadAgent();
      else render();
    });
  }

  // ----- rows -----
  const labelOf = (s: Step, i: number, all: Step[]): string => {
    if (isIncoming(s)) return agentName(all, i, subagents) ?? s.label;
    if (isHiddenThinking(s)) return S.notRecorded(s.tokens?.output);
    return s.label;
  };

  function stepRow(e: Entry, all: Step[], bars: ReturnType<typeof durationBars>): HTMLElement {
    const s = e.step;
    const members = e.fold?.members ?? [e.i];
    const on = pick !== null && members.includes(pick);
    const ms = e.fold?.ms ?? s.durationMs;
    const b = h(
      "button",
      {
        type: "button",
        class: "tj-step nc-sl-step",
        "data-i": e.i,
        "data-k": s.kind,
        "data-area": areaOf(s),
        ...(isIncoming(s) ? { "data-in": true } : {}),
        ...(s.error ? { "data-err": true } : {}),
        ...(on ? { "aria-current": "true" } : {}),
      },
      h("span", { class: "tj-kind", ...(isMcp(s) ? { title: s.tool! } : {}) }, kindName(s)),
      h("span", { class: "nc-trunc" }, labelOf(s, e.i, all)),
      s.error ? h("span", { class: "nc-dot nc-tone-crit", title: S.error }) : null,
      s.write ? h("span", { class: "nc-badge nc-tone-warn tj-write", title: S.writeTitle }, s.write) : null,
      s.shotKb ? h("span", { class: "nc-badge tj-img", title: S.screenshotTitle }, S.screenshotBadge) : null,
      s.server ? h("span", { class: "nc-badge tj-srv", title: s.server }, serverShort(s.server)) : null,
      e.fold ? h("span", { class: "nc-badge tj-fold" }, `+${members.length - 1}`) : null,
      s.kind === "tool" && ms !== undefined
        ? h("span", { class: "tj-dur", "aria-hidden": "true", ...(bars.slow(ms) ? { "data-slow": true } : {}) }, h("i", { style: `width:${Math.max(6, Math.round(Math.sqrt(bars.ratio(ms)) * 100))}%` }))
        : h("span", { class: "tj-dur", "aria-hidden": "true" }),
      h("small", {}, s.kind === "tool" ? fmtDuration(ms) : fmtClock(s.ts).slice(0, 5)),
    );
    return h("li", {}, b);
  }

  function drawList(): void {
    const all = current();
    const entries = shown();
    const display = [...(fold ? foldEntries(entries) : entries)].reverse();
    const bars = durationBars(all);
    const frag: HTMLElement[] = [];
    const live = !agent && running() ? [...all].reverse().find((s) => s.pending) : undefined;
    if (live) {
      frag.push(h("li", { class: "tj-live" }, h("span", { class: "nc-dot nc-tone-info nc-breathe" }), h("span", { class: "tj-kind" }, kindName(live)), h("span", { class: "nc-trunc" }, live.label), h("small", {}, live.ts ? fmtDuration(Date.now() - live.ts) : S.liveRow)));
    }
    for (const r of groupRows(display)) {
      if ("row" in r) frag.push(stepRow(r.row, all, bars));
      else {
        const g = r.group;
        const isOpen = open.has(g.key) || g.run.some((e) => pick !== null && (e.fold?.members ?? [e.i]).includes(pick));
        const head = h("button", { type: "button", class: "tj-grp", "data-grp": g.key, "aria-expanded": String(isOpen) }, icon("chevron-right"), h("span", { class: "nc-trunc" }, S.groupLabel(g.thinking, g.shell)), h("small", {}, fmtDuration(g.ms)));
        frag.push(h("li", { class: "tj-group" }, head, isOpen ? h("ul", { class: "tj-grpbody" }, ...g.run.map((e) => stepRow(e, all, bars))) : null));
      }
    }
    setKids(list, ...(display.length ? frag : [h("li", { class: "tj-none" }, S.nothingMatches)]));
    counter.textContent = S.counter(entries.length, all.length);
    resetBtn.hidden = !filtersActive(filters);
    newestBtn.hidden = !unseen;
    newestBtn.textContent = S.newSteps(unseen);
    drawStrip(entries);
  }

  function drawStrip(entries: Entry[]): void {
    const all = current();
    const on = new Set(entries.map((e) => e.i));
    setKids(
      strip,
      ...all.map((s, i) =>
        h("button", {
          type: "button",
          class: "tj-tick",
          "data-i": i,
          "data-k": s.kind,
          "data-area": areaOf(s),
          ...(isIncoming(s) ? { "data-in": true } : {}),
          ...(s.error ? { "data-err": true } : {}),
          ...(pick === i ? { "aria-pressed": "true" } : {}),
          ...(on.has(i) ? {} : { "data-dim": true }),
          title: `${s.tool ?? s.kind}: ${s.label.slice(0, 60)}`,
          "aria-label": S.stepAria(i + 1),
        }),
      ),
    );
    const count = new Map<string, number>();
    for (const s of all) count.set(areaOf(s), (count.get(areaOf(s)) ?? 0) + 1);
    setKids(
      legend,
      ...[...count.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([a, n]) => h("button", { type: "button", class: "tj-leg", "data-area": a, "aria-pressed": String(filters.area === a) }, h("i"), S.areas[a] ?? a, h("small", {}, String(n)))),
    );
  }

  function drawFilterMenu(): void {
    const all = current();
    const kindBoxes: { k: Step["kind"]; input: HTMLInputElement; label: HTMLElement }[] = (["user", "assistant", "thinking", "tool"] as const).map((k) => {
      const input = h("input", { type: "checkbox", "data-kind": k, ...(filters.kinds.includes(k) ? { checked: true } : {}) });
      input.addEventListener("change", () => {
        filters = { ...filters, kinds: kindBoxes.filter((x) => x.input.checked).map((x) => x.k) };
        drawList();
        drawDetail();
      });
      return { k, input, label: h("label", { class: "nc-check" }, input, S.kinds[k]) };
    });
    const select = (id: string, labelText: string, first: string, values: [string, string][], value: string, set: (v: string) => void) => {
      const sel = h("select", { class: "nc-input", id, "aria-label": labelText }, h("option", { value: "" }, first), ...values.map(([v, t]) => h("option", { value: v }, t)));
      sel.value = value;
      sel.addEventListener("change", () => {
        set(sel.value);
        drawList();
        drawDetail();
      });
      return sel;
    };
    const counts = new Map<string, number>();
    for (const s of all) if (s.tool) counts.set(s.tool, (counts.get(s.tool) ?? 0) + 1);
    const areas = [...new Set(all.map(areaOf))].sort();
    const servers = serverNames(all);
    const errors = h("input", { type: "checkbox", id: "f-errors", ...(filters.errorsOnly ? { checked: true } : {}) });
    errors.addEventListener("change", () => {
      filters = { ...filters, errorsOnly: errors.checked };
      drawList();
      drawDetail();
    });
    const foldBox = h("input", { type: "checkbox", id: "f-fold", ...(fold ? { checked: true } : {}) });
    foldBox.addEventListener("change", () => {
      fold = foldBox.checked;
      drawList();
    });
    setKids(
      filterMenu,
      h("span", { class: "nc-label" }, S.filterKind),
      ...kindBoxes.map((x) => x.label),
      h("span", { class: "nc-label" }, S.filterTool),
      select("f-tool", S.filterTool, S.allTools, toolNames(all).map((t) => [t, `${t} (${counts.get(t)})`]), filters.tool, (v) => (filters = { ...filters, tool: v })),
      h("span", { class: "nc-label" }, S.filterArea),
      select("f-area", S.filterArea, S.allAreas, areas.map((a) => [a, S.areas[a] ?? a]), filters.area, (v) => (filters = { ...filters, area: v })),
      servers.length ? h("span", { class: "nc-label" }, S.filterServer) : null,
      servers.length ? select("f-server", S.filterServer, S.allServers, servers.map((v) => [v, v]), filters.server, (v) => (filters = { ...filters, server: v })) : null,
      h("label", { class: "nc-check" }, errors, S.errorsOnly),
      h("label", { class: "nc-check" }, foldBox, S.fold),
    );
    search.value = filters.query;
  }

  // ----- detail -----
  function metaGrid(all: Step[], i: number): HTMLElement {
    const s = all[i]!;
    const req = requestOf(all, i);
    const info = infoOf(all)[i]!;
    const M = S.meta;
    const pairs: [string, string][] = [
      [M.step, `${i + 1}/${all.length}`],
      [M.time, fmtClock(s.ts)],
      [M.duration, fmtDuration(s.durationMs) || "–"],
    ];
    if (req?.tokens) {
      pairs.push([M.tokens, `${fmtTokens(req.tokens.input)} / ${fmtTokens(req.tokens.output)}`], [M.cache, `${fmtTokens(req.tokens.cacheRead)} / ${fmtTokens(req.tokens.cacheWrite)}`]);
    }
    if (req?.context !== undefined) pairs.push([M.context, `${fmtTokens(req.context)}${req.contextPercent !== undefined ? ` · ${Math.round(req.contextPercent)}%` : ""}`]);
    const d = info.delta ?? (req ? infoOf(all)[all.indexOf(req)]?.delta : undefined);
    if (d !== undefined) pairs.push([M.delta, fmtDelta(d)]);
    const rt = resultTokens(s);
    pairs.push([M.result, rt === undefined ? "–" : `~${fmtTokens(rt)} tokens`]);
    const model = s.model ?? req?.model;
    if (model) pairs.push([M.model, model]);
    if (s.server) pairs.push([M.server, s.server]);
    if (s.sidechain) pairs.push([M.source, M.subagent]);
    return h("dl", { class: "tj-meta-grid nc-sl-meta" }, ...pairs.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v))));
  }

  function shotBlock(s: Step, i: number): HTMLElement {
    const st = shots.get(i);
    if (st?.state === "ready" && st.url) {
      const img = h("img", { src: st.url, alt: S.screenshot, class: "tj-shotimg" });
      return h("figure", { class: "tj-shot" }, img, h("figcaption", {}, S.screenshotCaption(s.shotKb ?? 0)));
    }
    if (st?.state === "loading") return h("p", { class: "tj-meta", role: "status" }, S.screenshotLoading);
    const b = button(S.showScreenshot(s.shotKb ?? 0), { "data-shot": true }, () => void showShot(s, i));
    return h("div", {}, b, st?.state === "failed" ? h("p", { class: "tj-meta", role: "alert" }, S.screenshotFailed) : null);
  }

  async function shotFromRoute(id: string, s: Step, a?: { agentId: string; runId?: string }): Promise<string> {
    const r = await ctx.call("trace.shot", { sessionId: id, toolUseId: s.toolUseId ?? "", ...(a ? { agentId: a.agentId, ...(a.runId ? { runId: a.runId } : {}) } : {}) });
    if (!("url" in r)) throw new Error("no screenshot");
    return r.url;
  }

  async function showShot(s: Step, i: number): Promise<void> {
    shots.set(i, { state: "loading" });
    drawDetail();
    try {
      const url = await (opts.loadShot ?? shotFromRoute)(sessionId, s, agent ?? undefined);
      shots.set(i, { state: "ready", url });
    } catch {
      shots.set(i, { state: "failed" });
    }
    if (!gone) drawDetail();
  }

  function drawDetail(): void {
    const all = current();
    const i = pick !== null && pick < all.length ? pick : null;
    if (i === null) {
      setKids(detailBox);
      return;
    }
    const s = all[i]!;
    detailBox.dataset.area = areaOf(s);
    const kids: (HTMLElement | null)[] = [metaGrid(all, i)];
    kids.push(
      h(
        "h3",
        { class: "nc-label tj-dh" },
        h("span", { class: "tj-chip", "data-area": areaOf(s) }, h("i"), S.areas[areaOf(s)] ?? areaOf(s)),
        isMcp(s) ? s.tool! : kindName(s),
        s.error ? h("span", { class: "nc-badge nc-tone-crit" }, S.error) : null,
        s.write ? h("span", { class: "nc-badge nc-tone-warn" }, s.write) : null,
      ),
    );
    const links = agent ? [] : agentLinks(all, i);
    if (links.length) {
      kids.push(
        h(
          "p",
          { class: "tj-meta tj-link" },
          h("span", { class: "nc-label" }, S.agentLabel),
          h("b", {}, agentName(all, i, subagents) ?? ""),
          ...links.map((l) => button(S.linkRole(l.arrow, l.role, l.i + 1), { "data-variant": "quiet", "data-goto": l.i }, () => pickStep(l.i))),
        ),
      );
    }
    kids.push(h("pre", { class: "tj-code" }, isHiddenThinking(s) ? S.notRecordedBody(s.tokens?.output) : s.detail));
    if (s.kind === "tool" && s.edits?.length) {
      kids.push(h("h3", { class: "nc-label" }, S.written));
      for (const e of s.edits) {
        kids.push(h("pre", { class: "tj-code tj-lines" }, ...lineDiff(e.old, e.new).map((l) => h("span", { "data-d": l.kind }, `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`))));
      }
    }
    if (s.shotKb) kids.push(h("h3", { class: "nc-label" }, S.screenshot), shotBlock(s, i));
    setKids(detailBox, ...kids);
    detailBox.scrollTop = 0;
  }

  // ----- selection -----
  function pickStep(i: number | null): void {
    pick = i;
    if (i !== null && i === (shown().at(-1)?.i ?? -1)) unseen = 0;
    drawList();
    drawDetail();
    list.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
  }

  function move(by: 1 | -1, test?: (s: Step) => boolean): void {
    const entries = shown();
    const display = [...entries].reverse();
    if (!display.length) return;
    const at = pick === null ? -1 : display.findIndex((e) => e.i === pick);
    if (!test) {
      const next = Math.max(0, Math.min(display.length - 1, (at < 0 ? -1 : at) + by));
      pickStep(display[next]!.i);
      return;
    }
    const hit = findFrom(display, at < 0 ? (by === 1 ? -1 : display.length) : at, by, test);
    if (hit) pickStep(hit.i);
  }

  // ----- context menu -----
  function copy(text: string): void {
    void navigator.clipboard?.writeText(text).catch(() => {});
  }

  function showMenu(i: number, x: number, y: number): void {
    const s = current()[i]!;
    closeMenu();
    const items: { id: string; label: string; hint?: string; title?: string; disabled?: boolean; run(): void }[] = [
      { id: "detail", label: S.menu.copyDetail, run: () => copy(s.detail) },
      { id: "md", label: S.menu.copyMarkdown, run: () => copy(stepMarkdown(s, kindName(s))) },
    ];
    if (s.file) items.push({ id: "path", label: S.menu.copyPath, run: () => copy(s.file!) });
    if (!external()) {
      const live = isLive();
      items.push({
        id: "transcript",
        label: S.menu.showInTranscript,
        ...(live ? { hint: S.menu.showHint, title: S.menu.showTitle, disabled: true } : {}),
        run: () => {
          requestReveal({ sessionId, ...(s.toolUseId ? { toolUseId: s.toolUseId } : {}), ...(s.ts !== undefined ? { ts: s.ts } : {}) });
          ctx.open({ kind: "session", id: sessionId });
        },
      });
    }
    items.push({
      id: "files",
      label: S.menu.filesTab,
      run: () => {
        revealFile = s.file;
        setTab("files");
      },
    });
    if (s.tool) items.push({ id: "tool", label: S.menu.onlyTool(s.tool), run: () => setFilters({ ...filters, tool: s.tool! }) });
    items.push({ id: "area", label: S.menu.onlyArea(areaOf(s)), run: () => setFilters({ ...filters, area: areaOf(s) }) });

    const m = h("div", { class: "nc-menu tj-ctxmenu", role: "menu", popover: "manual" });
    for (const it of items) {
      const b = h("button", { type: "button", class: "nc-menu-item", role: "menuitem", "data-ctx": it.id, ...(it.disabled ? { "aria-disabled": "true" } : {}), ...(it.title ? { title: it.title } : {}) }, h("span", {}, it.label), it.hint ? h("small", { class: "nc-menu-hint" }, it.hint) : null);
      b.addEventListener("click", () => {
        if (it.disabled) return;
        closeMenu();
        it.run();
      });
      m.append(b);
    }
    document.body.append(m);
    menu = m;
    m.addEventListener("toggle", (e) => {
      if ((e as ToggleEvent).newState === "closed" && menu === m) closeMenu();
    });
    openMenuAt(m, x, y);
  }

  function closeMenu(): void {
    if (!menu) return;
    const m = menu;
    menu = undefined;
    m.remove();
  }

  // ----- tabs and page -----
  function setFilters(f: Filters): void {
    filters = f;
    tab = "steps";
    render();
  }

  function setTab(t: Tab): void {
    tab = t;
    render();
  }

  function openAgent(a: SubagentInfo): void {
    agent = a;
    agentSteps = [];
    tab = "steps";
    filters = noFilters();
    pick = null;
    unseen = 0;
    render();
    void loadAgent();
  }

  function backToMain(): void {
    agent = null;
    agentSteps = [];
    filters = noFilters();
    pick = null;
    render();
  }

  function drawSub(): void {
    const tabs = h("div", { class: "tj-tabs", role: "tablist", "aria-label": S.trajectory });
    for (const t of TABS) {
      const b = h("button", { type: "button", class: "nc-tab", role: "tab", "data-tab": t, "aria-selected": String(t === tab) }, S.tabs[t]);
      b.addEventListener("click", () => setTab(t));
      tabs.append(b);
    }
    setKids(sub, tabs);
    sub.hidden = view !== "data";
  }

  function stateMarkup(): HTMLElement | null {
    if (view === "none") return h("div", { class: "nc-empty" }, h("p", {}, S.noSession));
    if (view === "loading") return h("div", { class: "nc-empty", role: "status" }, h("span", { class: "nc-spin", "data-size": "lg" }), h("span", { class: "nc-sr" }, S.loading));
    if (view === "empty") return h("div", { class: "nc-empty" }, h("p", {}, S.noSteps));
    if (view === "error") {
      return h(
        "div",
        { class: "nc-error", role: "alert" },
        icon("alert"),
        h("div", { class: "nc-error-text" }, h("strong", {}, S.loadFailedTitle), h("span", {}, S.loadFailed)),
        h("div", { class: "nc-error-act" }, button(S.retry, { "data-act": "retry" }, () => {
          view = "loading";
          render();
          void loadMain();
        })),
      );
    }
    return null;
  }

  function render(): void {
    if (gone) return;
    files?.destroy();
    files = undefined;
    const ok = view === "data";
    drawSub();
    stateBox.hidden = ok;
    setKids(stateBox, stateMarkup());
    stepsBox.hidden = !ok || tab !== "steps";
    other.hidden = !ok || tab === "steps";
    agentBar.hidden = !ok || !agent || tab !== "steps";
    if (agent) {
      const x = agent as SubagentInfo & { description?: string; type?: string };
      setKids(agentBar, button(S.backToMain, { id: "back-main", "data-variant": "quiet" }, backToMain), h("span", { class: "nc-label" }, S.subagent), h("span", { class: "nc-trunc" }, [x.description ?? x.label, x.type].filter(Boolean).join(" · ")));
      agentBar.querySelector("button")?.prepend(icon("chevron-left"));
    }
    if (!ok) return;
    if (tab === "steps") {
      const all = current();
      if (pick === null || pick >= all.length) {
        pick = shown().at(-1)?.i ?? null;
        unseen = 0;
      }
      drawFilterMenu();
      drawList();
      drawDetail();
      return;
    }
    if (tab === "prompts") setKids(other, promptsView(steps, (i) => { pick = i; agent = null; setTab("steps"); }));
    else if (tab === "agents") setKids(other, agentsView(subagents, openAgent));
    else if (tab === "stats") setKids(other, statsView(steps, subagents.length));
    else {
      if (!filesLoaded) void loadFiles();
      files = filesView({ steps, info: fileInfo, ...(opts.diff ? { diff: opts.diff } : {}), ...(revealFile ? { reveal: revealFile } : {}) });
      revealFile = undefined;
      setKids(other, files.el);
    }
  }

  // ----- events -----
  list.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!t) return;
    if (t.dataset.grp !== undefined) {
      const g = Number(t.dataset.grp);
      if (open.has(g)) open.delete(g);
      else open.add(g);
      drawList();
    } else if (t.dataset.i !== undefined) pickStep(Number(t.dataset.i));
  });
  list.addEventListener("contextmenu", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>(".tj-step");
    if (!t || t.dataset.i === undefined) return;
    e.preventDefault();
    const i = Number(t.dataset.i);
    pickStep(i);
    showMenu(i, e.clientX, e.clientY);
  });
  strip.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>(".tj-tick");
    if (t?.dataset.i !== undefined) pickStep(Number(t.dataset.i));
  });
  legend.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>(".tj-leg");
    if (!t) return;
    filters = { ...filters, area: filters.area === t.dataset.area ? "" : (t.dataset.area ?? "") };
    drawFilterMenu();
    drawList();
    drawDetail();
  });
  search.addEventListener("input", () => {
    filters = { ...filters, query: search.value };
    drawList();
    drawDetail();
  });
  resetBtn.addEventListener("click", () => {
    filters = noFilters();
    drawFilterMenu();
    drawList();
    drawDetail();
  });
  newestBtn.addEventListener("click", () => {
    unseen = 0;
    pickStep(shown().at(-1)?.i ?? null);
  });

  const onKey = (e: KeyboardEvent): void => {
    if (gone || !root.isConnected || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.matches?.("input, select, textarea")) return;
    if (document.querySelector(":popover-open")) return;
    if (view !== "data" || tab !== "steps") return;
    const detailScroll = (n: number) => detailBox.scrollBy?.(0, n * 20);
    const act: Record<string, () => void> = {
      j: () => move(1),
      k: () => move(-1),
      e: () => move(1, isError),
      E: () => move(-1, isError),
      p: () => move(1, isPrompt),
      P: () => move(-1, isPrompt),
      "/": () => search.focus(),
      PageDown: () => detailScroll(5),
      PageUp: () => detailScroll(-5),
    };
    const fn = act[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };
  document.addEventListener("keydown", onKey);

  render();
  const ready = sessionId ? loadMain() : Promise.resolve();

  return {
    ready,
    pick: (i) => {
      pick = i;
      if (view === "data" && tab === "steps") {
        drawList();
        drawDetail();
      }
    },
    destroy() {
      gone = true;
      unsub?.();
      document.removeEventListener("keydown", onKey);
      closeMenu();
      files?.destroy();
      root.remove();
    },
  };
}

export const trajectoryTab: InsightTab = {
  id: "trajectory",
  title: S.insightTabs.trajectory!,
  mount(el, ctx, sessionId) {
    const handle = mountTrajectory(el, { ctx, sessionId });
    return () => handle.destroy();
  },
};
