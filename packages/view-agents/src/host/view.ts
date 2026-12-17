import type { PrepareReply } from "@kedalion/contract/agents";
import { effect } from "../../../ui/src/core/signal";
import { notify } from "../../../ui/src/core/services";
import { connection } from "../../../ui/src/core/socket";
import { mountBatchBar, mountTrash, openRowMenu, registerActionCommands, sessionActions, type PreparedLaunch } from "../actions";
import { focusTerminalWhenReady } from "../panes/terminals";
import { loadUiState, saveUiState } from "../../../ui/src/core/ui-state";
import { createCtx, type AgentsCtx, type PaneTarget } from "../ctx";
import { mountInsight } from "../insight";
import { mountPane, type PaneParts } from "../panes";
import { mountSidebar, registerSidebarCommands, stateFor } from "../sidebar";
import { focusRow } from "../sidebar/state";
import { SIDEBAR_WIDTH, clampSidebar, type UiStateDeps } from "../sidebar/ui-state";
import { createAgentsStore } from "../state/store";
import { agentsHostStrings as S } from "@kedalion/strings";
import { mountSkillsPage } from "../skills";
import { mountUsageCard, mountUsageView, usageTab } from "../usage";
import { trajectoryTab } from "../trajectory";
import "../css/host.css";

export interface AgentsHostDeps {
  /** A ready ctx (tests); by default a ctx over a new store, disposed on unmount. */
  ctx?: AgentsCtx;
  /** Stored-state backend of the sidebar. */
  uiState?: UiStateDeps;
}

const KEY_STEP = 16;
const FOCUS_KEY = "kedalion.agents.focus";

/** The stored pane target (session, project or folder) back as a `PaneTarget`; anything else is ignored. */
function parseFocus(raw: unknown): PaneTarget | null {
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  if (r.kind === "session" && typeof r.id === "string" && r.id) return { kind: "session", id: r.id };
  if (r.kind === "project" && typeof r.key === "string" && r.key) return { kind: "project", key: r.key };
  if (r.kind === "folder" && typeof r.id === "string" && r.id) return { kind: "folder", id: r.id };
  return null;
}

/** Keeps the launch a `prepare` / `session.restart` reply returned, per session id, until the pane takes it. */
function withPrepared(ctx: AgentsCtx): { ctx: AgentsCtx; take(id: string): PreparedLaunch | undefined } {
  const held = new Map<string, PreparedLaunch>();
  const inner = ctx.call;
  const wrapped = (async (name: string, input: unknown) => {
    const reply = await (inner as (n: string, i: unknown) => Promise<unknown>)(name, input);
    if (name === "prepare" || name === "session.restart") {
      const r = reply as PrepareReply | undefined;
      if (r && r.ok === true) held.set(r.sessionId, r);
    }
    return reply;
  }) as typeof ctx.call;
  ctx.call = wrapped;
  return {
    ctx,
    take(id) {
      const p = held.get(id);
      held.delete(id);
      return p;
    },
  };
}

function mountSash(root: HTMLElement, ctx: AgentsCtx): { el: HTMLElement; destroy(): void } {
  const sash = document.createElement("div");
  sash.className = "ag-sash";
  sash.tabIndex = 0;
  sash.setAttribute("role", "separator");
  sash.setAttribute("aria-orientation", "vertical");
  sash.setAttribute("aria-label", S.sash);
  sash.setAttribute("aria-valuemin", String(SIDEBAR_WIDTH.min));
  sash.setAttribute("aria-valuemax", String(SIDEBAR_WIDTH.max));

  const show = (w: number): void => {
    root.style.setProperty("--ag-side", `${w}px`);
    sash.setAttribute("aria-valuenow", String(w));
  };
  const commit = (w: number): void => {
    const next = clampSidebar(w);
    show(next);
    if (ctx.ui.get().widths.sidebar !== next) ctx.ui.set({ ...ctx.ui.get(), widths: { sidebar: next } });
  };

  let drag: { x: number; w: number } | null = null;
  const move = (e: PointerEvent): void => {
    if (drag) show(clampSidebar(drag.w + e.clientX - drag.x));
  };
  const end = (e: PointerEvent): void => {
    if (!drag) return;
    commit(drag.w + e.clientX - drag.x);
    drag = null;
    sash.removeAttribute("data-dragging");
    sash.removeEventListener("pointermove", move);
  };
  sash.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, w: ctx.ui.get().widths.sidebar };
    sash.setAttribute("data-dragging", "");
    sash.setPointerCapture?.(e.pointerId);
    sash.addEventListener("pointermove", move);
    e.preventDefault();
  });
  sash.addEventListener("pointerup", end);
  sash.addEventListener("pointercancel", end);
  sash.addEventListener("dblclick", () => commit(SIDEBAR_WIDTH.def));
  sash.addEventListener("keydown", (e) => {
    const w = ctx.ui.get().widths.sidebar;
    const d = e.key === "ArrowLeft" ? -KEY_STEP : e.key === "ArrowRight" ? KEY_STEP : e.key === "Home" ? -9999 : e.key === "End" ? 9999 : 0;
    if (d) {
      e.preventDefault();
      commit(w + d * (e.shiftKey ? 5 : 1));
    } else if (e.key === "Enter") commit(SIDEBAR_WIDTH.def);
  });

  const stop = effect(() => show(ctx.ui.get().widths.sidebar));
  return {
    el: sash,
    destroy() {
      stop();
      sash.remove();
    },
  };
}

/**
 * The Agents view: sidebar | sash | pane. Creates the store and ctx, mounts the areas, registers the commands and
 * disposes everything on unmount. After a reconnect the shown session is re-sent; nothing else is reloaded.
 */
export function mountAgents(el: HTMLElement, deps: AgentsHostDeps = {}): () => void {
  const ownStore = !deps.ctx;
  const base = deps.ctx ?? createCtx(createAgentsStore());
  const held = withPrepared(base);
  const ctx = held.ctx;
  const actions = sessionActions(ctx);

  const root = document.createElement("div");
  root.className = "ag-fill";
  const side = document.createElement("div");
  side.className = "ag-side";
  const main = document.createElement("div");
  main.className = "ag-main";
  const sash = mountSash(root, ctx);
  root.append(side, sash.el, main);
  // The view's top bar: the shell adds pop-out and settings to `.nc-top-end`.
  const top = document.createElement("header");
  top.className = "nc-top";
  const topEnd = document.createElement("div");
  topEnd.className = "nc-top-end";
  top.append(topEnd);
  const startNew = async (rowId: string): Promise<void> => {
    const r = await actions.run("newSession", [rowId]);
    const sid = r.prepared?.sessionId;
    if (!sid) return;
    const st = stateFor(ctx);
    for (const ms of [0, 60, 200]) setTimeout(() => focusRow(st, `s:${sid}`), ms);
  };
  const newBtn = document.createElement("button");
  newBtn.type = "button";
  newBtn.className = "nc-btn ag-top-new";
  newBtn.setAttribute("data-variant", "primary");
  newBtn.title = S.newSessionTitle;
  newBtn.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-plus"/></svg>${S.newSession}`;
  newBtn.addEventListener("click", () => {
    const f = ctx.focus.get();
    const id = f?.kind === "session" ? f.id : f?.kind === "project" ? `project:${f.key}` : f?.kind === "folder" ? `folder:${f.id}` : undefined;
    if (id === undefined) notify.notice(S.selectProject);
    else void startNew(id);
  });
  topEnd.append(newBtn);
  el.append(top, root);

  const offs: Array<() => void> = [];
  offs.push(effect(() => void (ctx.ui.get().sidebarHidden ? root.setAttribute("data-hidden", "1") : root.removeAttribute("data-hidden"))));

  offs.push(
    mountSidebar(side, ctx, {
      batchBar: (box) => mountBatchBar(box, ctx),
      rowMenu: (ids, at) => void openRowMenu(ctx, ids, at),
      openSession: (id) => void actions.run("start", [id]),
      newSession: (key) => void startNew(`project:${key}`),
      usageCard: (box, head) => mountUsageCard(box, ctx, head),
      stripHost: topEnd,
      ...(deps.uiState ? { uiState: deps.uiState } : {}),
    }),
  );

  const tabs = [trajectoryTab, usageTab];
  const parts: PaneParts = {
    skills: (box, c) => mountSkillsPage(box, c),
    usage: (box, c) => mountUsageView(box, c),
    trash: (box, c) => mountTrash(box, c),
    insight: (box, c) => mountInsight(box, c, tabs),
    headActions: (ids) => actions.menuFor(ids),
    takePrepared: (id) => held.take(id),
  };
  offs.push(mountPane(main, ctx, parts));

  const focusStore: UiStateDeps = deps.uiState ?? { get: (k) => loadUiState(k), put: (k, v) => saveUiState(k, v) };
  let alive = true;
  offs.push(() => void (alive = false));
  void Promise.resolve(focusStore.get(FOCUS_KEY))
    .then((raw) => {
      const t = parseFocus(raw);
      if (alive && t && ctx.focus.get() === null) ctx.open(t);
    })
    .catch(() => {});
  offs.push(
    ctx.focus.subscribe((t) => {
      if (t && (t.kind === "session" || t.kind === "project" || t.kind === "folder")) focusStore.put(FOCUS_KEY, t);
    }),
  );

  const launchOf = new Map<string, string>();
  offs.push(
    ctx.store.sessions.subscribe((list) => {
      const f = ctx.focus.get();
      if (f?.kind === "session") {
        const lid = launchOf.get(f.id);
        const next = lid ? list.find((s) => s.launchId === lid && s.id !== f.id) : undefined;
        if (next) {
          const sel = ctx.selection.get();
          if (sel.includes(f.id)) ctx.selection.set(sel.map((x) => (x === f.id ? next.id : x)));
          const hadFocus = main.contains(document.activeElement);
          ctx.open({ kind: "session", id: next.id });
          if (hadFocus) void focusTerminalWhenReady(ctx, next.id);
        }
      }
      for (const s of list) if (s.launchId) launchOf.set(s.id, s.launchId);
    }),
  );

  offs.push(registerSidebarCommands(ctx), registerActionCommands(ctx));

  let last = connection.get();
  offs.push(
    connection.subscribe((s) => {
      const was = last;
      last = s;
      if (s !== "open" || was === "open") return;
      const f = ctx.focus.get();
      const id = f?.kind === "session" && document.hasFocus() && document.visibilityState !== "hidden" ? f.id : null;
      void (ctx.call as (n: string, i: unknown) => Promise<unknown>)("shown", { sessionId: id }).catch(() => {});
    }),
  );

  return () => {
    for (const off of offs.reverse()) off();
    sash.destroy();
    if (ownStore) ctx.store.dispose();
    top.remove();
    root.remove();
  };
}
