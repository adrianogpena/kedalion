import { initMenu, openMenuAt, pointFromKey } from "@kedalion/nocturne/popover-menu.js";
import type { AgentsTree } from "@kedalion/contract/agents";
import { saveSetting, setting } from "../../../ui/src/core/config";
import { effect, signal } from "../../../ui/src/core/signal";
import { onTopic } from "../../../ui/src/core/socket";
import type { AgentsCtx } from "../ctx";
import { agentsPanesStrings as PS, agentsSidebarStrings as S } from "@kedalion/strings";

import { pickAndAddProject } from "../tree/add-project";
import { mountTree } from "../tree/mount";
import { mountAttention } from "./attention";
import { goNextWaiting, multiSelect } from "./commands";
import {
  archivedCount,
  bucketCounts,
  BUCKETS,
  filterCount,
  filterSessions,
  listedBuckets,
  nextTime,
  parseQuery,
  STATUS_KEYS,
  titleNote,
  toggleStatus,
  type Bucket,
  type FilterResult,
  type TimeMode,
} from "./filters";
import { rangeIds, reselect } from "./navigation";
import { LIST_FOCUS, remember, rowElements, selectedSessionId, stateFor } from "./state";
import { bindUiState, type UiStateDeps } from "./ui-state";

export interface SidebarSlots {
  /** The batch bar of g5 (`mountBatchBar`), mounted into the given element. */
  batchBar(el: HTMLElement): () => void;
  /** Context menu of a row (`openRowMenu`). */
  rowMenu(ids: string[], at: { x: number; y: number }): void;
  /** Content of the Usage card pinned at the bottom (`mountUsageCard`); the card is left out without it. */
  usageCard?(el: HTMLElement, head: HTMLElement): () => void;
  openSession?(id: string): void;
  newSession?(projectKey: string): void;
  /** Where the status strip (working, waiting, do-not-disturb) mounts; the sidebar itself without it. */
  stripHost?: HTMLElement;
  /** Stored-state backend; the core `ui.state.get` / `ui.state.put` routes by default. */
  uiState?: UiStateDeps;
}

/** Key of the indexer-down text in the `status` topic `errors` map (lifecycle.md "Indexer Worker failure"). */
const INDEXER_ERROR_KEY = "agents.indexer";

const BUCKET_LABEL: Record<Bucket, string> = {
  running: S.bucketRunning,
  waiting: S.bucketWaiting,
  done: S.bucketDone,
  idle: S.bucketIdle,
  error: S.bucketError,
  stopped: S.bucketStopped,
};
const TIME_LABEL: Record<TimeMode, string> = { all: S.timeAll, today: S.timeToday, "3d": S.time3d, "7d": S.time7d };
const SORTS: Array<[AgentsTree["sort"], string]> = [
  ["manual", S.sortManual],
  ["recent", S.sortRecent],
  ["actionable", S.sortActionable],
];

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};

const icon = (name: string, attrs = ""): string => `<svg class="nc-icon" ${attrs} aria-hidden="true"><use href="#i-${name}"/></svg>`;

let menuSeq = 0;

export function mountSidebar(el: HTMLElement, ctx: AgentsCtx, slots: SidebarSlots): () => void {
  const st = stateFor(ctx);
  const off: Array<() => void> = [];
  const uid = ++menuSeq;
  const fltId = `ag-flt-${uid}`;

  const aside = mk("aside", "nc-scards ag-sidebar", { "aria-label": S.asideLabel });
  el.append(aside);

  const tools = mk("div", "nc-scards-tools");
  const searchRow = mk("div", "nc-scards-search");
  const wrap = mk("span", "nc-input-wrap", { "data-start": "" });
  wrap.innerHTML = icon("search");
  const input = mk("input", "nc-input", { type: "search", placeholder: S.searchPlaceholder, "aria-label": S.searchLabel, autocomplete: "off", "data-ag-search": "" });
  wrap.append(input);
  const fltBtn = mk("button", "nc-btn ag-flt-btn", { type: "button", "data-variant": "quiet", "data-icon": "", popovertarget: fltId, "aria-label": S.filterLabel });
  fltBtn.innerHTML = icon("filter");
  const badge = mk("span", "nc-count ag-flt-count");
  badge.hidden = true;
  fltBtn.append(badge);
  searchRow.append(wrap, fltBtn);

  const menu = mk("div", "nc-menu nc-scards-menu", { id: fltId, popover: "", role: "group", "aria-label": S.filterMenuLabel });
  menu.append(mk("span", "nc-label", {}, S.filterStatus));
  const bucketRows = new Map<Bucket, { row: HTMLElement; box: HTMLInputElement; num: HTMLElement }>();
  for (const b of BUCKETS) {
    const row = mk("label", "nc-check");
    const box = mk("input", "", { type: "checkbox", value: b });
    const num = mk("span", "nc-scards-num");
    row.append(box, document.createTextNode(BUCKET_LABEL[b]), num);
    menu.append(row);
    bucketRows.set(b, { row, box, num });
  }
  menu.append(mk("span", "nc-label", {}, S.filterTime));
  const timeBtn = mk("button", "nc-menu-item ag-time", { type: "button", "data-keep": "" });
  menu.append(timeBtn);
  const archivedNote = mk("span", "nc-scards-num ag-archived");
  menu.append(archivedNote);
  initMenu(menu);

  const chips = mk("div", "nc-chips", { "aria-label": S.chipsLabel });
  const hint = mk("div", "ag-sb-hint nc-hint");
  hint.hidden = true;
  tools.append(searchRow, menu, chips, hint);

  const statusLine = mk("div", "ag-sb-status", { role: "status" });
  statusLine.hidden = true;

  const body = mk("div", "nc-scards-body");
  const cardWrap = mk("div", "nc-scard-wrap");
  const card = mk("details", "nc-scard", { open: "" });
  const summary = mk("summary");
  summary.innerHTML = icon("chevron-right");
  const cardTitle = mk("span", "", {}, S.sessionsCard);
  const note = mk("span", "ag-note");
  summary.append(cardTitle, note);
  const listHost = mk("div", "ag-sb-list", { "data-focus-scope": LIST_FOCUS });
  card.append(summary, statusLine, listHost);
  const cardMenuBtn = mk("button", "nc-btn nc-scard-menu", { type: "button", "data-variant": "quiet", "data-icon": "", "data-size": "sm", "aria-label": S.cardMenu.replace("{card}", S.sessionsCard) });
  cardMenuBtn.innerHTML = icon("more");
  const addProjectBtn = mk("button", "nc-btn nc-scard-menu ag-sb-addproject", { type: "button", "data-variant": "quiet", "data-icon": "", "data-size": "sm", title: PS.addProject, "aria-label": PS.addProject });
  addProjectBtn.innerHTML = icon("plus");
  addProjectBtn.addEventListener("click", () => void pickAndAddProject(ctx));
  cardWrap.append(card, addProjectBtn, cardMenuBtn);
  const indexerBar = mk("div", "nc-banner nc-tone-crit ag-indexer-bar", { role: "alert" });
  indexerBar.hidden = true;
  const indexerText = mk("div", "nc-banner-text");
  indexerBar.append(indexerText);
  body.append(indexerBar, cardWrap);
  off.push(
    onTopic("status", (d) => {
      const text = (d as { errors?: Record<string, string> } | null)?.errors?.[INDEXER_ERROR_KEY];
      indexerText.textContent = text ?? "";
      indexerBar.hidden = !text;
    }),
  );

  const fixed = mk("div", "nc-scards-fixed");
  const usageCard = mk("details", "nc-scard", { open: "" });
  const usageSummary = mk("summary");
  usageSummary.innerHTML = icon("chevron-right");
  usageSummary.append(mk("span", "", {}, S.usageCard));
  const usageBody = mk("div", "nc-scard-body ag-usage-body");
  usageCard.append(usageSummary, usageBody);
  const usageWrap = mk("div", "nc-scard-wrap");
  const usageMenuBtn = mk("button", "nc-btn nc-scard-menu", { type: "button", "data-variant": "quiet", "data-icon": "", "data-size": "sm", "aria-label": S.cardMenu.replace("{card}", S.usageCard) });
  usageMenuBtn.innerHTML = icon("more");
  usageWrap.append(usageCard, usageMenuBtn);
  fixed.append(usageWrap);
  off.push(effect(() => { usageMenuBtn.hidden = setting<boolean | undefined>("usage.pinBottom") !== false; }));
  if (slots.usageCard) off.push(slots.usageCard(usageBody, usageSummary));
  else fixed.hidden = true;

  const batch = mk("div", "ag-batchslot");
  const strip = mk("div", "ag-sb-strip", { role: "group", "aria-label": S.stripLabel });
  const workingEl = mk("span", slots.stripHost ? "nc-btn ag-sb-working" : "ag-sb-working", slots.stripHost ? { "data-variant": "quiet", "data-size": "sm" } : {});
  const waitingBtn = mk("button", "nc-btn ag-sb-waiting", { type: "button", "data-variant": "quiet", "data-size": "sm", title: S.stripWaitingTitle });
  const dndBtn = mk("button", "nc-btn ag-sb-dnd", { type: "button", "data-variant": "quiet", "data-icon": "", "data-size": "sm" });
  waitingBtn.addEventListener("click", () => goNextWaiting(ctx));
  dndBtn.addEventListener("click", () => void saveSetting({ agents: { doNotDisturb: setting<boolean>("agents.doNotDisturb") !== true } }));
  strip.append(workingEl, waitingBtn, dndBtn);
  off.push(
    effect(() => {
      const dnd = setting<boolean>("agents.doNotDisturb") === true;
      dndBtn.innerHTML = icon(dnd ? "bell-off" : "bell");
      dndBtn.setAttribute("aria-label", dnd ? S.stripDndOn : S.stripDndOff);
      dndBtn.setAttribute("aria-pressed", String(dnd));
    }),
  );
  const paintStrip = (list: readonly { status: string; archived?: boolean }[]): void => {
    const live = list.filter((s) => !s.archived);
    const dot = (tone: string): string => (slots.stripHost ? `<span class="nc-dot nc-tone-${tone}"></span>` : "");
    workingEl.innerHTML = dot("info") + S.stripWorking(live.filter((s) => s.status === "running" || s.status === "starting").length);
    waitingBtn.innerHTML = dot("warn") + S.stripWaiting(live.filter((s) => s.status === "needs-you").length);
  };
  paintStrip(ctx.store.sessions.get());
  off.push(ctx.store.sessions.subscribe(paintStrip));
  if (slots.stripHost) {
    strip.classList.add("ag-sb-strip-top");
    slots.stripHost.prepend(strip);
    off.push(() => strip.remove());
    aside.append(tools, body, fixed, batch);
  } else aside.append(tools, strip, body, fixed, batch);
  off.push(slots.batchBar(batch));

  st.refs.search = input;
  st.refs.list = listHost;

  const result = signal<FilterResult>({ ids: null, snippets: new Map(), parsed: { full: false, needle: "" }, filters: st.filters.get() });
  const treeFilter = signal<{ ids: ReadonlySet<string>; snippets: ReadonlyMap<string, string> } | null>(null);

  off.push(
    mountTree(listHost, ctx, {
      rowMenu: slots.rowMenu,
      openSession: slots.openSession,
      newSession: slots.newSession,
      filter: treeFilter,
    }),
  );
  off.push(mountAttention(ctx));
  off.push(bindUiState(ctx, slots.uiState));

  // search text -> stream search
  const onQuery = (q: string): void => {
    if (input.value !== q) input.value = q;
    const p = parseQuery(q);
    const s = st.search.state.get();
    if (!p.full || !p.needle) {
      if (s.status !== "idle") st.search.cancel();
    } else if (s.needle !== p.needle || s.status === "idle" || s.status === "failed") st.search.run(p.needle);
  };
  onQuery(st.query.get());
  off.push(st.query.subscribe(onQuery));
  input.value = st.query.get();
  const onInput = (): void => st.query.set(input.value);
  input.addEventListener("input", onInput);

  // filters
  off.push(
    effect(() => {
      const parsed = parseQuery(st.query.get());
      const ss = st.search.state.get();
      const res = filterSessions({
        sessions: ctx.store.sessions.get(),
        filters: st.filters.get(),
        query: st.query.get(),
        now: Date.now(),
        hits: ss.needle === parsed.needle ? ss.hits : undefined,
      });
      result.set(res);
      st.visible.set(res.ids);
      treeFilter.set(res.ids ? { ids: res.ids, snippets: res.snippets } : null);
    }),
  );

  // menu, badge and chips
  off.push(
    effect(() => {
      const f = st.filters.get();
      const counts = bucketCounts(ctx.store.sessions.get());
      const listed = new Set(listedBuckets(counts, f));
      for (const [b, r] of bucketRows) {
        r.row.hidden = !listed.has(b);
        r.num.textContent = String(counts[b]);
        r.box.checked = f.status.has(b);
      }
      timeBtn.textContent = `${S.filterTimeCycle}: ${TIME_LABEL[f.time]}`;
      const arch = archivedCount(ctx.store.sessions.get());
      archivedNote.textContent = S.archivedCount.replace("{n}", String(arch));
      archivedNote.hidden = arch === 0;
      const n = filterCount(f);
      badge.hidden = n === 0;
      badge.textContent = String(n);
      fltBtn.setAttribute("aria-label", n ? S.filterActive.replace("{n}", String(n)) : S.filterLabel);
      const out: HTMLElement[] = [];
      const chip = (label: string, v: string): void => {
        const b = mk("button", "nc-chip", { type: "button", "data-v": v, "aria-label": S.chipRemove.replace("{label}", label) }, label);
        b.insertAdjacentHTML("beforeend", icon("x", "data-x"));
        out.push(b);
      };
      for (const b of BUCKETS) if (f.status.has(b)) chip(BUCKET_LABEL[b], `s:${b}`);
      if (f.time !== "all") chip(TIME_LABEL[f.time], "t");
      chips.replaceChildren(...out);
    }),
  );
  menu.addEventListener("change", (e) => {
    const box = e.target as HTMLInputElement;
    if (box.type !== "checkbox") return;
    const b = box.value as Bucket;
    if (st.filters.get().status.has(b) !== box.checked) st.filters.set(toggleStatus(st.filters.get(), b));
  });
  timeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    st.filters.set(nextTime(st.filters.get()));
  });
  chips.addEventListener("click", (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>("[data-v]")?.dataset.v;
    if (!v) return;
    const f = st.filters.get();
    st.filters.set(v === "t" ? { ...f, time: "all" } : toggleStatus(f, v.slice(2) as Bucket));
    fltBtn.focus();
  });

  // status line, count, title note, loading
  off.push(
    effect(() => {
      const res = result.get();
      const ss = st.search.state.get();
      const loading = !ctx.ui.get().loaded || ctx.store.tree.get() === null;
      let text = "";
      if (loading) text = S.loading;
      else if (res.parsed.full && ss.status === "searching") text = S.searching;
      else if (res.ids && res.ids.size === 0) text = S.noMatch.replace("{key}", "0");
      statusLine.textContent = text;
      statusLine.hidden = !text;
      listHost.hidden = loading;
      hint.hidden = !res.parsed.full;
      hint.textContent = res.parsed.full ? S.searchHintFull : "";
      const tree = ctx.store.tree.get();
      const sel = ctx.selection.get();
      note.textContent = titleNote(
        { selected: sel.length > 1 ? sel.length : 0, filtered: res.ids !== null, actionable: tree?.sort === "actionable", activeOnTop: tree?.view === "active" },
        { selected: (n) => S.titleSelected.replace("{n}", String(n)), filtered: S.titleFiltered, actionable: S.titleActionable, activeOnTop: S.titleActiveOnTop },
      );
    }),
  );

  // cards state
  let applying = false;
  off.push(
    effect(() => {
      const ui = ctx.ui.get();
      applying = true;
      card.open = !ui.sections.collapsed.includes("sessions");
      usageCard.open = !ui.sections.collapsed.includes("usage");
      applying = false;
      usageWrap.hidden = ui.sections.hidden.includes("usage");
      aside.inert = ui.sidebarHidden;
      aside.toggleAttribute("data-hidden", ui.sidebarHidden);
    }),
  );
  const onToggle = (id: "sessions" | "usage", open: boolean): void => {
    if (applying) return;
    const ui = ctx.ui.get();
    const collapsed = ui.sections.collapsed.filter((x) => x !== id);
    if (!open) collapsed.push(id);
    if (collapsed.length === ui.sections.collapsed.length && collapsed.every((x) => ui.sections.collapsed.includes(x))) return;
    ctx.ui.set({ ...ui, sections: { ...ui.sections, collapsed } });
  };
  card.addEventListener("toggle", () => onToggle("sessions", card.open));
  usageCard.addEventListener("toggle", () => onToggle("usage", usageCard.open));

  // header menus
  const cardMenu = mk("div", "nc-menu", { popover: "", role: "menu" });
  aside.append(cardMenu);
  const openItems = (btn: HTMLElement, items: Array<{ label: string; checked?: boolean; run(): void }>): void => {
    cardMenu.replaceChildren(
      ...items.map((it) => {
        const b = mk("button", "nc-menu-item", { type: "button", role: it.checked === undefined ? "menuitem" : "menuitemradio" }, it.label);
        if (it.checked !== undefined) b.setAttribute("aria-checked", String(it.checked));
        b.addEventListener("click", () => it.run());
        return b;
      }),
    );
    const r = btn.getBoundingClientRect();
    openMenuAt(cardMenu, r.left, r.bottom, btn);
  };
  const patch = (p: Parameters<AgentsCtx["store"]["patchTree"]>[0]): void => void ctx.store.patchTree(p).catch(() => undefined);
  cardMenuBtn.addEventListener("click", () => {
    const tree = ctx.store.tree.get();
    openItems(cardMenuBtn, [
      ...SORTS.map(([v, label]) => ({ label, checked: tree?.sort === v, run: () => patch({ op: "sort", value: v }) })),
      { label: tree?.view === "active" ? S.viewNormal : S.viewActive, run: () => patch({ op: "view", value: tree?.view === "active" ? "normal" : "active" }) },
    ]);
  });
  usageMenuBtn.addEventListener("click", () => {
    openItems(usageMenuBtn, [
      { label: S.hide, run: () => ctx.ui.set({ ...ctx.ui.get(), sections: { ...ctx.ui.get().sections, hidden: [...new Set([...ctx.ui.get().sections.hidden, "usage"])] } }) },
    ]);
  });

  // keys
  const shownSessionIds = (): string[] =>
    rowElements(st)
      .filter((r) => r.dataset.key?.startsWith("s:") && !r.hidden && !r.closest("[hidden]"))
      .map((r) => r.dataset.key!.slice(2));

  listHost.addEventListener(
    "click",
    (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(".nc-tree-row[data-key]");
      if (!row?.dataset.key?.startsWith("s:")) return;
      const id = row.dataset.key.slice(2);
      if (e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        ctx.selection.set(rangeIds(shownSessionIds(), st.anchor ?? selectedSessionId(ctx), id));
        row.focus({ preventScroll: true });
        return;
      }
      st.anchor = id;
      setTimeout(() => {
        if (listHost.contains(document.activeElement)) return;
        rowElements(st).find((r) => r.dataset.key === `s:${id}`)?.focus({ preventScroll: true });
      }, 0);
    },
    true,
  );

  listHost.addEventListener(
    "keydown",
    (e) => {
      const target = e.target as HTMLElement;
      const row = target.closest<HTMLElement>(".nc-tree-row[data-key]");
      const ctxPoint = row ? pointFromKey(e) : null;
      if (row && ctxPoint) {
        const key = row.dataset.key!;
        let ids: string[];
        if (key.startsWith("s:")) {
          const id = key.slice(2);
          const sel = ctx.selection.get();
          ids = sel.includes(id) ? [...sel] : [id];
        } else ids = row.dataset.collapse ? [row.dataset.collapse] : [];
        if (ids.length) slots.rowMenu(ids, ctxPoint);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "*") {
        e.preventDefault();
        e.stopPropagation();
        st.filters.set(nextTime(st.filters.get()));
        return;
      }
      const bucket = STATUS_KEYS[e.key];
      if (bucket) {
        e.preventDefault();
        e.stopPropagation();
        st.filters.set(toggleStatus(st.filters.get(), bucket));
        return;
      }
      if (!row) return;
      if (e.key === " " && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        multiSelect(ctx);
      } else if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp") && sessionOf(row)) {
        e.preventDefault();
        e.stopPropagation();
        const ids = shownSessionIds();
        const at = ids.indexOf(sessionOf(row)!);
        const nextId = ids[Math.max(0, Math.min(ids.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))];
        if (nextId === undefined) return;
        const anchor = st.anchor ?? sessionOf(row)!;
        st.anchor = anchor;
        ctx.selection.set(rangeIds(ids, anchor, nextId));
        rowElements(st)
          .find((r) => r.dataset.key === `s:${nextId}`)
          ?.focus({ preventScroll: true });
      } else if (e.key === "Escape") {
        const sel = ctx.selection.get();
        if (sel.length > 1 || (sel.length === 1 && sel[0] !== selectedSessionId(ctx))) {
          e.preventDefault();
          ctx.selection.set([]);
        }
      }
    },
    true,
  );
  const sessionOf = (row: HTMLElement): string | undefined => (row.dataset.key?.startsWith("s:") ? row.dataset.key.slice(2) : undefined);

  input.addEventListener("keydown", (e) => {
    if (e.key === "*" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      st.filters.set(nextTime(st.filters.get()));
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (input.value) st.query.set("");
      else listHost.querySelector<HTMLElement>(".nc-tree-row[tabindex='0']")?.focus();
    } else if (e.key === "ArrowDown" || e.key === "Enter") {
      e.preventDefault();
      const rows = rowElements(st).filter((r) => !r.hidden && !r.closest("[hidden]"));
      (rows.find((r) => r.dataset.key?.startsWith("s:")) ?? rows[0])?.focus();
    }
  });

  // previous session memory and selection survival
  remember(ctx);
  off.push(ctx.focus.subscribe(() => remember(ctx)));

  const keysNow = (): string[] => rowElements(st).map((r) => r.dataset.key!);
  let curKeys = keysNow();
  let prevKeys: string[] = [];
  const mo = new MutationObserver(() => {
    const next = keysNow();
    if (next.join("\n") !== curKeys.join("\n")) {
      prevKeys = curKeys;
      curKeys = next;
    }
  });
  mo.observe(listHost, { childList: true, subtree: true });
  off.push(() => mo.disconnect());
  let timer: ReturnType<typeof setTimeout> | undefined;
  off.push(
    ctx.store.sessions.subscribe(() => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        const id = selectedSessionId(ctx);
        if (!id) return;
        const alive = new Set(ctx.store.sessions.get().filter((s) => !s.archived).map((s) => `s:${s.id}`));
        if (alive.has(`s:${id}`)) return;
        const target = reselect(prevKeys.length ? prevKeys : curKeys, `s:${id}`, alive, keysNow());
        const row = target ? rowElements(st).find((r) => r.dataset.key === target) : undefined;
        if (!row) {
          ctx.focus.set(null);
          ctx.selection.set([]);
          return;
        }
        row.focus({ preventScroll: true });
        row.click();
      }, 0);
    }),
  );
  off.push(() => {
    if (timer !== undefined) clearTimeout(timer);
  });

  return () => {
    for (const u of off.reverse()) u();
    input.removeEventListener("input", onInput);
    if (st.refs.list === listHost) st.refs = {};
    aside.remove();
  };
}
