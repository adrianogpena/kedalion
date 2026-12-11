import { overlaysStrings as S } from "../strings/overlays";
import { el, iconButton } from "./dom";

export const PANEL_MAX = 20;
const LOG_MAX = 200;

export type LogEntry = {
  id: string;
  view: string;
  title: string;
  body: string;
  path?: string;
  url?: string;
  scope?: string;
  muted: boolean;
  time: number;
};

export function relativeTime(time: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 60) return S.justNow;
  const m = Math.floor(s / 60);
  if (m < 60) return S.minutesAgo(m);
  const h = Math.floor(m / 60);
  if (h < 24) return S.hoursAgo(h);
  return S.daysAgo(Math.floor(h / 24));
}

function isEntry(v: unknown): v is LogEntry {
  return typeof v === "object" && v !== null && typeof (v as LogEntry).id === "string";
}

export type Panel = {
  /** Feeds a `toast` topic payload: one entry, or the whole log. */
  feed(data: unknown): void;
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  entries(): LogEntry[];
  destroy(): void;
};

export function createNotifications(root: HTMLElement, onOpen: (entry: LogEntry) => void): Panel {
  let log: LogEntry[] = [];
  let open = false;
  const panel = el("aside", "ov-notifs", { "aria-label": S.notificationsTitle, "data-open": "false" });
  panel.hidden = true;
  const head = el("header", "ov-notifs-head");
  head.append(el("h2", "", {}, S.notificationsTitle));
  const x = iconButton("x", S.close);
  x.addEventListener("click", () => close());
  head.append(x);
  const list = el("ul", "ov-notifs-list");
  panel.append(head, list);
  root.append(panel);

  function render(): void {
    list.replaceChildren();
    const shown = log.slice(0, PANEL_MAX);
    if (shown.length === 0) {
      list.append(el("li", "ov-notifs-empty", {}, S.noNotifications));
      return;
    }
    for (const e of shown) {
      const li = el("li", "ov-notif", { "data-id": e.id });
      const top = el("div", "ov-notif-top");
      top.append(el("strong", "ov-notif-title", {}, e.title));
      if (e.muted) top.append(el("span", "nc-chip", { "data-role": "muted" }, S.muted));
      top.append(el("span", "nc-chip", { "data-role": "view" }, e.view));
      const time = el("time", "ov-notif-time", { title: new Date(e.time).toLocaleString() }, relativeTime(e.time));
      top.append(time);
      li.append(top, el("pre", "ov-notif-body", {}, e.body));
      if (e.url || e.path) {
        li.dataset.link = "";
        li.tabIndex = 0;
        li.addEventListener("click", () => onOpen(e));
        li.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") onOpen(e);
        });
      }
      list.append(li);
    }
  }

  function close(): void {
    open = false;
    panel.hidden = true;
    panel.dataset.open = "false";
  }

  const onKey = (e: KeyboardEvent): void => {
    if (open && e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener("keydown", onKey);
  render();

  return {
    feed(data) {
      if (Array.isArray(data)) log = data.filter(isEntry).slice(0, LOG_MAX);
      else if (isEntry(data)) log = [data, ...log.filter((e) => e.id !== data.id)].slice(0, LOG_MAX);
      else return;
      render();
    },
    open() {
      open = true;
      panel.hidden = false;
      panel.dataset.open = "true";
      render();
    },
    close,
    toggle() {
      if (open) close();
      else this.open();
    },
    isOpen: () => open,
    entries: () => log,
    destroy() {
      document.removeEventListener("keydown", onKey);
      panel.remove();
    },
  };
}
