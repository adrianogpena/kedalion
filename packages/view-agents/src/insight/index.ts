import { renderTabs, wireTabs } from "@kedalion/nocturne/tab-strip.js";
import type { AgentsCtx, InsightTab, PaneTarget } from "../ctx";
import { agentsTrajectoryStrings as S } from "@kedalion/strings";
import "../css/trajectory.css";
import { h, icon } from "../trajectory/dom";

const PANEL = "insight-panel";
const ARM_MS = 1200;

/** Keys that jump to a page after `g`; Usage has no key. */
export const PAGE_KEYS: Record<string, string> = { t: "trajectory", a: "activity" };

/** The keys hint with each single-letter key in a `<kbd>`. */
function keyHint(text: string): (string | HTMLElement)[] {
  const out: (string | HTMLElement)[] = [];
  let last = 0;
  for (const m of text.matchAll(/(^|[\s/])([a-z])(?=$|[\s/])/g)) {
    const at = m.index! + m[1]!.length;
    out.push(text.slice(last, at), h("kbd", {}, m[2]!));
    last = at + 1;
  }
  out.push(text.slice(last));
  return out;
}

export interface InsightTarget {
  tab: string;
  sessionId: string;
}

/** Where the Insight pages show: the focus when it is an insight target, else the first selected session. */
export function targetOf(ctx: AgentsCtx, tabs: InsightTab[]): InsightTarget {
  const f: PaneTarget | null = ctx.focus.get();
  if (f && f.kind === "insight") return { tab: tabs.some((t) => t.id === f.tab) ? f.tab : (tabs[0]?.id ?? ""), sessionId: f.sessionId };
  return { tab: tabs[0]?.id ?? "", sessionId: ctx.selection.get()[0] ?? "" };
}

/** The Insight header (Back, three page tabs) and the active page; follows `ctx.focus`. Returns the disposer. */
export function mountInsight(el: HTMLElement, ctx: AgentsCtx, tabs: InsightTab[]): () => void {
  let target = targetOf(ctx, tabs);
  let stop: (() => void) | undefined;
  let gone = false;
  let armed = 0;

  const back = h("a", { class: "nc-btn", "data-size": "sm", "data-variant": "quiet", href: "#", title: S.backTitle }, icon("chevron-left"), S.back);
  const list = h("div", { class: "in-tabs", role: "tablist", "aria-label": S.insight });
  const keys = h("span", { class: "in-keys", title: S.keys }, ...keyHint(S.keys));
  const badge = h("span", { class: "nc-badge", "data-variant": "live", hidden: true });
  const head = h("header", { class: "in-head" }, back, list, keys, badge);
  const panel = h("div", { class: "in-panel", id: PANEL, role: "tabpanel" });
  const root = h("div", { class: "in-host" }, head, panel);
  el.append(root);

  const goBack = () => {
    if (target.sessionId) ctx.open({ kind: "session", id: target.sessionId });
  };
  back.addEventListener("click", (e) => {
    e.preventDefault();
    goBack();
  });

  const openTab = (id: string) => {
    if (id === target.tab || !tabs.some((t) => t.id === id)) return;
    ctx.open({ kind: "insight", tab: id, sessionId: target.sessionId });
  };

  wireTabs(list, { onSelect: openTab, onClose: () => {}, onMenu: () => {} });

  function drawBadge(): void {
    const row = ctx.store.sessions.get().find((x) => x.id === target.sessionId) as { status?: string; foreign?: boolean } | undefined;
    const key = (target.tab !== "trajectory" && target.tab !== "activity") || !row ? "" : row.foreign ? "external" : row.status === "running" ? "running" : "stopped";
    badge.hidden = !key;
    badge.textContent = key ? (S.badge[key] ?? "") : "";
    if (key === "running") badge.setAttribute("data-variant", "live");
    else badge.removeAttribute("data-variant");
  }

  function drawTabs(): void {
    drawBadge();
    renderTabs(list, { tabs: tabs.map((t) => ({ id: t.id, title: t.title })), active: target.tab, panelId: PANEL });
  }

  function mountPage(): void {
    stop?.();
    stop = undefined;
    panel.replaceChildren();
    const tab = tabs.find((t) => t.id === target.tab);
    if (!tab) return;
    panel.setAttribute("aria-labelledby", `tab-${tab.id}`);
    stop = tab.mount(panel, ctx, target.sessionId);
  }

  drawTabs();
  mountPage();

  const unsubSessions = ctx.store.sessions.subscribe(drawBadge);
  const unsub = ctx.focus.subscribe((f) => {
    if (gone || !f || f.kind !== "insight") return;
    const next = targetOf(ctx, tabs);
    if (next.tab === target.tab && next.sessionId === target.sessionId) return;
    target = next;
    drawTabs();
    mountPage();
  });

  const onKey = (e: KeyboardEvent): void => {
    if (gone || !root.isConnected || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.matches?.("input, select, textarea")) return;
    if (document.querySelector(":popover-open, dialog[open]")) return;
    if (armed && Date.now() - armed < ARM_MS) {
      armed = 0;
      const page = PAGE_KEYS[e.key];
      if (page && tabs.some((x) => x.id === page)) {
        e.preventDefault();
        openTab(page);
      }
      return;
    }
    armed = e.key === "g" ? Date.now() : 0;
    if (e.key === "Escape" || (target.tab === "trajectory" && (e.key === "v" || e.key === "q"))) {
      e.preventDefault();
      goBack();
    }
  };
  document.addEventListener("keydown", onKey);

  return () => {
    gone = true;
    unsub();
    unsubSessions();
    document.removeEventListener("keydown", onKey);
    stop?.();
    root.remove();
  };
}
