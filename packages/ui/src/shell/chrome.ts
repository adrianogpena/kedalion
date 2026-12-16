import { config, setting } from "../core/config";
import { effect, signal, type Signal } from "../core/signal";
import { notify } from "../core/services";
import { connection, onTopic, popout as socketPopout } from "../core/socket";
import { route } from "../core/router";
import { views } from "../core/registry";
import { uiShellStrings as S } from "@kedalion/strings";

export const BUSY_AFTER_MS = 1200;

/** Title a view publishes for its current screen; cleared when the view changes. */
export const viewTitle: Signal<string | undefined> = signal<string | undefined>(undefined);

/** Views with a source that has been busy for 1200 ms. */
export const busyViews: Signal<ReadonlySet<string>> = signal<ReadonlySet<string>>(new Set());

const rawBadge: Signal<number> = signal(0);

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

/** The view a status source belongs to: the key up to its first `.` or `:`. */
export function viewOfSource(source: string): string {
  const i = source.search(/[.:]/);
  return i < 0 ? source : source.slice(0, i);
}

/** Title text: `<badge> <view label> · Kedalion`, `<view title> — Kedalion` with a published title, a bare title in a pop-out. */
export function titleText(label: string, published: string | undefined, badge: number, isPopout: boolean): string {
  if (isPopout) return published ?? label;
  const prefix = badge > 0 ? `(${badge}) ` : "";
  if (published) return `${prefix}${published}${S.titleViewSep}${S.appName}`;
  return `${prefix}${label}${S.titleSep}${S.appName}`;
}

/** Title badge, busy marks and the standing app-wide error from the `status` topic, and the document title. */
export function mountStatus(popout: string | undefined = socketPopout): () => void {
  const timers = { set: setTimeout, clear: clearTimeout };
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const busy = new Set<string>();

  const publishBusy = (): void => {
    const next = new Set<string>();
    for (const s of busy) next.add(viewOfSource(s));
    busyViews.set(next);
  };

  const offStatus = onTopic("status", (data) => {
    if (!isRec(data)) return;
    const badges = isRec(data.badges) ? data.badges : {};
    let n = 0;
    for (const v of Object.values(badges)) if (typeof v === "number") n += v;
    rawBadge.set(n);

    const flags = isRec(data.busy) ? data.busy : {};
    for (const [source, on] of Object.entries(flags)) {
      if (on === true) {
        if (busy.has(source) || pending.has(source)) continue;
        pending.set(
          source,
          timers.set(() => {
            pending.delete(source);
            busy.add(source);
            publishBusy();
          }, BUSY_AFTER_MS),
        );
      } else {
        const t = pending.get(source);
        if (t !== undefined) timers.clear(t);
        pending.delete(source);
        if (busy.delete(source)) publishBusy();
      }
    }
    for (const source of [...pending.keys(), ...busy]) {
      if (flags[source] === true) continue;
      const t = pending.get(source);
      if (t !== undefined) timers.clear(t);
      pending.delete(source);
      if (busy.delete(source)) publishBusy();
    }

    const errors = isRec(data.errors) ? data.errors : {};
    const app = errors.app;
    notify.errorBar("status:app", typeof app === "string" ? app : undefined);
  });

  const offTitle = effect(() => {
    const r = route.get();
    const label = views.get().find((v) => v.id === (popout ?? r.view))?.title ?? "";
    const base = popout !== undefined ? popout : r.view;
    const badge = setting<unknown>("agents.doNotDisturb") === true ? 0 : rawBadge.get();
    document.title = titleText(label || base || S.appName, viewTitle.get(), badge, popout !== undefined);
  });

  return () => {
    offStatus();
    offTitle();
    for (const t of pending.values()) timers.clear(t);
    pending.clear();
    busy.clear();
    busyViews.set(new Set());
    rawBadge.set(0);
  };
}

/** The connection bar ("lost") and the ended/stopped screen. */
export function mountConnection(root: HTMLElement): () => void {
  const screen = document.createElement("div");
  screen.className = "sh-end";
  screen.setAttribute("role", "alert");
  screen.hidden = true;
  const text = document.createElement("p");
  text.className = "sh-end-text";
  screen.append(text);
  root.append(screen);

  const apply = (s: string): void => {
    notify.errorBar("connection", s === "lost" ? S.serverLost : s === "ended" ? S.sessionEnded : undefined);
    if (s === "ended" || s === "stopped") {
      text.textContent = s === "ended" ? S.sessionEnded : S.stopped;
      screen.hidden = false;
    } else {
      screen.hidden = true;
    }
  };
  apply(connection.get());
  const off = connection.subscribe(apply);
  return () => {
    off();
    notify.errorBar("connection", undefined);
    screen.remove();
  };
}

const DEPTHS = new Set(["ink", "dusk", "slate", "paper"]);

/** Applies `appearance.*` and the Nocturne palette of `editor.syntaxTheme` to `<html>`; runs now and on every config change. */
export function mountAppearance(): () => void {
  const root = document.documentElement;
  return effect(() => {
    config.get();
    const a = setting<Rec | undefined>("appearance");
    const get = <T>(key: string, fallback: T): T => {
      const v = (isRec(a) ? a[key] : undefined) ?? setting<unknown>(`appearance.${key}`);
      return (v === undefined ? fallback : v) as T;
    };
    const depth = get<string>("depth", "auto");
    root.setAttribute("data-theme", DEPTHS.has(depth) ? depth : "auto");
    if (setting<unknown>("editor.syntaxTheme") === "nocturne-tinted") root.setAttribute("data-palette", "tinted");
    else root.removeAttribute("data-palette");
    const density = get<string>("density", "cozy");
    if (density === "cozy") root.removeAttribute("data-density");
    else root.setAttribute("data-density", density);
    root.toggleAttribute("data-nightshift", get<boolean>("nightShift", false) === true);
    if (get<string>("reduceMotion", "") === "on") root.setAttribute("data-motion", "reduce");
    else root.removeAttribute("data-motion");
    if (get<boolean>("menuLabels", false) === true) root.removeAttribute("data-rail");
    else root.setAttribute("data-rail", "mini");
    const style = document.getElementById("kd-theme");
    if (style) style.textContent = `:root{color-scheme:${depth === "auto" ? "light dark" : depth === "paper" ? "light" : "dark"}}`;
  });
}
