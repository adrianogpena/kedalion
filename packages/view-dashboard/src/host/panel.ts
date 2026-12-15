import { el, icon, iconButton } from "../../../ui/src/overlays/dom";
import { api } from "../api";
import { panelRenderer } from "../registry";
import { dashboardHostStrings as S } from "@kedalion/strings";
import { kindIcon } from "../kinds";
import { kindTitle } from "../kinds";
import type { HeaderAction, LayoutItem, MenuItem, PanelConfig, PanelCtx, PanelHandle, PanelKind, SourceState } from "../types";
import type { Box } from "./grid";
import { subscribeSource } from "./source";

export interface PanelHooks {
  collapse(id: string): void;
  menu(panel: Panel, anchor: HTMLElement): void;
  openConfig(panel: Panel): void;
  openSide(panel: Panel, type: string, arg: unknown): void;
  saveConfig(id: string, patch: PanelConfig): Promise<void>;
  /** The Set up button of the not-set-up gate when the kind has no config form. */
  openSettings(): void;
}

const messageOf = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export const defaultsOf = (kind: PanelKind | undefined): PanelConfig =>
  Object.fromEntries((kind?.fields ?? []).filter((f) => f.default !== undefined).map((f) => [f.key, structuredClone(f.default)]));

const notConfigured = (s: SourceState | undefined): boolean => !!s && !s.ok && /not-configured/.test(s.error.code);

function ageText(ms: number): string {
  const min = Math.floor(ms / 60000);
  if (min < 1) return S.justNow;
  if (min < 60) return S.minutesAgo(min);
  const h = Math.floor(min / 60);
  return h < 24 ? S.hoursAgo(h) : S.daysAgo(Math.floor(h / 24));
}

/** One panel on the grid: chrome, gates, the renderer's body and its collector subscription. */
export class Panel {
  readonly el: HTMLElement;
  private readonly head: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly iconSlot: HTMLElement;
  private readonly chipEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly collapseBtn: HTMLButtonElement;
  private readonly aerr: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly content: HTMLElement;
  private readonly gate: HTMLElement;
  private handle: PanelHandle | undefined;
  private unsub: (() => void) | undefined;
  private subKey = "";
  private data: unknown;
  private state: SourceState | undefined;
  private visible = true;
  private shown = true;
  private dead = false;
  private readonly actionsEl: HTMLElement;
  private readonly notifyEl: HTMLElement;
  private actionBtns: HTMLElement[] = [];
  private readonly ticker: ReturnType<typeof setInterval>;

  constructor(
    public item: LayoutItem,
    public kind: PanelKind | undefined,
    private readonly hooks: PanelHooks,
  ) {
    const a = this.el = el("section", "nc-host db-panel nc-cq", { "data-id": item.id, "data-kind": item.kind });
    this.head = el("header", "nc-host-head", { tabindex: "0", "data-drag": "" });
    this.iconSlot = el("span", "db-panel-icon");
    this.titleEl = el("h2", "nc-host-title");
    this.chipEl = el("span", "nc-chip db-count-chip");
    this.chipEl.hidden = true;
    this.subEl = el("span", "nc-host-sub");
    const actions = el("span", "nc-host-actions");
    this.collapseBtn = iconButton("chevron-down", S.collapse);
    this.collapseBtn.setAttribute("data-p", "collapse");
    const menuBtn = iconButton("more", S.panelMenu);
    menuBtn.setAttribute("data-p", "menu");
    menuBtn.setAttribute("aria-haspopup", "menu");
    this.actionsEl = actions;
    this.notifyEl = el("span", "db-notify", { title: S.notifyOn });
    this.notifyEl.append(icon("bell"));
    this.notifyEl.hidden = true;
    actions.append(this.notifyEl, this.collapseBtn, menuBtn);
    this.head.append(this.iconSlot, this.titleEl, this.chipEl, this.subEl, actions);
    this.aerr = el("div", "db-aerr");
    this.aerr.hidden = true;
    this.bodyEl = el("div", "nc-host-body");
    this.content = el("div", "db-content");
    this.gate = el("div", "db-gate");
    this.gate.hidden = true;
    this.bodyEl.append(this.content, this.gate);
    a.append(this.head, this.aerr, this.bodyEl, el("span", "nc-arrange-size", { "data-resize": "", "aria-hidden": "true" }));
    this.collapseBtn.addEventListener("click", () => hooks.collapse(this.item.id));
    menuBtn.addEventListener("click", () => hooks.menu(this, menuBtn));
    this.mountBody();
    this.drawActions();
    this.sync();
    this.ticker = setInterval(() => this.updateSub(), 30000);
  }

  get title(): string {
    return this.item.title || kindTitle(this.item.kind);
  }

  get defaultTitle(): string {
    return kindTitle(this.item.kind);
  }

  get iconName(): string {
    return this.item.icon || kindIcon(this.kind?.category ?? "", this.item.kind);
  }

  get config(): PanelConfig {
    return { ...defaultsOf(this.kind), ...(this.item.config ?? {}) };
  }

  get hasSource(): boolean {
    return !!this.kind?.source;
  }

  get pauses(): boolean {
    return this.kind?.pauseOffscreen !== false;
  }

  get subscribed(): boolean {
    return !!this.unsub;
  }

  get header(): HTMLElement {
    return this.head;
  }

  extraMenu(): MenuItem[] {
    return this.handle?.menu?.() ?? [];
  }

  /** Brings title, icon, collapsed state and grid position up to date. */
  sync(pos?: Box): void {
    const it = this.item;
    if (pos) this.el.style.cssText = `--x:${pos.x + 1};--y:${pos.y + 1};--w:${pos.w};--h:${pos.h}`;
    this.titleEl.textContent = this.title;
    this.head.setAttribute("aria-label", S.panelKeys(this.title));
    this.el.setAttribute("aria-label", this.title);
    this.iconSlot.replaceChildren(icon(this.iconName));
    const col = !!it.collapsed;
    if (col) this.el.setAttribute("data-collapsed", "");
    else this.el.removeAttribute("data-collapsed");
    this.bodyEl.hidden = col;
    const resize = this.el.querySelector<HTMLElement>("[data-resize]");
    if (resize) resize.hidden = col;
    this.collapseBtn.setAttribute("aria-expanded", String(!col));
    this.collapseBtn.setAttribute("aria-label", col ? S.expand : S.collapse);
    this.collapseBtn.title = col ? S.expand : S.collapse;
    this.collapseBtn.replaceChildren(icon(col ? "chevron-right" : "chevron-down"));
    this.notifyEl.hidden = this.config.notify !== true;
    this.applySub();
  }

  private drawActions(): void {
    for (const b of this.actionBtns) b.remove();
    let list: HeaderAction[] = [];
    try {
      list = this.handle?.headerActions?.() ?? [];
    } catch {
      list = [];
    }
    this.actionBtns = list.map((a) => {
      const b = iconButton(a.icon, a.label);
      b.setAttribute("data-p", a.id);
      b.addEventListener("click", () => a.run());
      return b;
    });
    this.actionsEl.prepend(...this.actionBtns);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.applySub();
  }

  /** False while the panel's layout is not the shown one. */
  setShown(v: boolean): void {
    this.shown = v;
    this.applySub();
  }

  /** Replaces the item's config effects: remounts the body and resubscribes. */
  reconfigure(): void {
    this.dropSub();
    this.handle?.destroy();
    this.handle = undefined;
    this.content.replaceChildren();
    this.data = undefined;
    this.state = undefined;
    this.chipEl.hidden = true;
    this.mountBody();
    this.drawActions();
    this.sync();
  }

  async refresh(): Promise<void> {
    const src = this.kind?.source;
    if (!src) return;
    this.setError("");
    try {
      await api.refresh(src, this.config);
    } catch (e) {
      this.setError(messageOf(e, S.sourceFailed));
    }
  }

  destroy(): void {
    this.dead = true;
    clearInterval(this.ticker);
    this.dropSub();
    try {
      this.handle?.destroy();
    } catch {
      // a failing renderer must not block removal
    }
    this.handle = undefined;
    this.el.remove();
  }

  private setError(text: string): void {
    this.aerr.hidden = !text;
    this.aerr.replaceChildren();
    if (!text) return;
    const note = el("p", "nc-host-note", { role: "alert" });
    note.append(icon("alert"), el("span", "", {}, text));
    this.aerr.append(note);
  }

  private ctx(): PanelCtx {
    const self = this;
    const run = async <T>(f: () => Promise<T>): Promise<T> => {
      this.setError("");
      try {
        return await f();
      } catch (e) {
        this.setError(messageOf(e, S.sourceFailed));
        throw e;
      }
    };
    const srcOf = (source?: string): string => {
      const s = source ?? this.kind?.source;
      if (!s) throw new Error(S.sourceFailed);
      return s;
    };
    return {
      get item() {
        return self.item;
      },
      get kind() {
        return self.kind as PanelKind;
      },
      get config() {
        return self.config;
      },
      act: (action, payload, source) => run(() => api.action(srcOf(source), action, self.config, payload)),
      stream: (name, payload, onLine, signal) => run(() => api.stream(srcOf(), name, self.config, payload, onLine, signal)),
      refresh: () => this.refresh(),
      saveConfig: async (patch) => {
        await this.hooks.saveConfig(this.item.id, patch);
        this.applySub();
      },
      openConfig: () => this.hooks.openConfig(this),
      openSide: (type, arg) => this.hooks.openSide(this, type, arg),
      setCount: (n) => {
        this.chipEl.hidden = n === undefined;
        this.chipEl.textContent = n === undefined ? "" : String(n);
      },
    };
  }

  private mountBody(): void {
    const r = this.kind ? panelRenderer(this.item.kind) : undefined;
    if (!r) {
      this.showGate(this.unavailable());
      this.content.hidden = true;
      return;
    }
    this.content.hidden = false;
    try {
      this.handle = r.mount(this.content, this.ctx());
    } catch (e) {
      this.showGate(this.hintBlock(S.noData, messageOf(e, S.sourceFailed)));
      this.content.hidden = true;
      return;
    }
    if (!this.hasSource) {
      this.hideGate();
      this.handle.update(undefined, undefined);
    } else this.paint();
  }

  private unavailable(): HTMLElement {
    return this.hintBlock(S.unavailableTitle, S.unavailableText(this.item.kind));
  }

  private hintBlock(title: string, text: string, ...extra: HTMLElement[]): HTMLElement {
    const box = el("div", "nc-host-hint");
    box.append(el("b", "", {}, title));
    if (text) box.append(el("span", "", {}, text));
    box.append(...extra);
    return box;
  }

  private showGate(node: HTMLElement): void {
    this.gate.replaceChildren(node);
    this.gate.hidden = false;
  }

  private hideGate(): void {
    this.gate.hidden = true;
    this.gate.replaceChildren();
    this.bodyEl.removeAttribute("aria-busy");
  }

  private onPush = (data: unknown, state: SourceState | undefined): void => {
    if (this.dead) return;
    this.data = data;
    this.state = state;
    this.paint();
  };

  /** Gates (loading, not set up, error) and the renderer update. */
  private paint(): void {
    if (!this.handle || !this.hasSource) return;
    const { data, state } = this;
    this.updateSub();
    if (state && !state.ok) {
      if (notConfigured(state)) return this.blocked(this.setUpGate(state.error.message));
      if (data === undefined) {
        const note = el("p", "nc-host-note", { role: "alert" });
        note.append(icon("alert"), el("span", "", {}, state.error.message || S.sourceFailed));
        return this.blocked(note, this.hintBlock(S.noData, S.noDataHint));
      }
      this.hideGate();
      this.content.hidden = false;
      const note = el("p", "nc-host-note", { role: "status", "data-tone": "warn" });
      note.append(icon("alert"), el("span", "", {}, S.keepData(state.error.message || S.sourceFailed)));
      this.gate.replaceChildren(note);
      this.gate.hidden = false;
      this.handle.update(data, state);
      return;
    }
    if (data === undefined) {
      const sk = el("div", "db-skel", { "aria-busy": "true", role: "status" });
      sk.append(el("span", "nc-sr", {}, S.loading));
      for (const w of ["80%", "95%", "60%", "88%"]) sk.append(el("span", "nc-skel", { style: `--w:${w}` }));
      this.bodyEl.setAttribute("aria-busy", "true");
      return this.blocked(sk);
    }
    this.hideGate();
    this.content.hidden = false;
    this.handle.update(data, state);
  }

  /** Subtitle: Loading…, or the mode/view/layout and the age of the last data. */
  private updateSub(): void {
    if (!this.hasSource) return;
    const { data, state } = this;
    if (state && !state.ok) {
      this.subEl.textContent = "";
      return;
    }
    if (data === undefined) {
      this.subEl.textContent = S.loading;
      return;
    }
    const cfg = this.config as Record<string, unknown>;
    const k = this.item.kind;
    const raw = k === "github-prs" ? cfg.mode : k === "jira-issues" ? cfg.view : k === "calendar" ? cfg.layout : undefined;
    const mode = typeof raw === "string" && raw ? raw : "";
    const at = state?.fetchedAt;
    const age = typeof at === "number" ? ageText(Date.now() - at) : "";
    this.subEl.textContent = [mode, age].filter(Boolean).join(" · ");
  }

  private blocked(...nodes: HTMLElement[]): void {
    this.content.hidden = true;
    this.gate.replaceChildren(...nodes);
    this.gate.hidden = false;
  }

  private setUpGate(message = ""): HTMLElement {
    const hasForm = (this.kind?.fields.length ?? 0) > 0;
    const connection = !message || /^The (connection|GitHub CLI)\b/.test(message);
    const toForm = hasForm && !connection;
    const b = el("button", "nc-btn", { type: "button", "data-variant": "primary" }, S.setUp);
    b.addEventListener("click", () => (toForm ? this.hooks.openConfig(this) : this.hooks.openSettings()));
    return this.hintBlock(connection ? message || S.notSetUp : message, toForm ? S.notSetUpHint : S.notSetUpSettings, b);
  }

  private wanted(): boolean {
    return this.hasSource && this.shown && !this.item.collapsed && !!this.handle && (this.visible || !this.pauses);
  }

  private dropSub(): void {
    this.unsub?.();
    this.unsub = undefined;
    this.subKey = "";
  }

  /** Subscribes or pauses the collector subscription; resubscribes when the config changed. */
  private applySub(): void {
    if (this.dead) return;
    const src = this.kind?.source;
    if (!src || !this.wanted()) {
      this.dropSub();
      return;
    }
    const key = JSON.stringify(this.config);
    if (this.unsub && key === this.subKey) return;
    this.dropSub();
    this.subKey = key;
    this.unsub = subscribeSource(src, this.config, this.onPush);
  }
}
