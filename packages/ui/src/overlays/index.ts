import { registerCommand } from "../core/registry";
import { go } from "../core/router";
import { rpc, type RouteShape } from "../core/rpc";
import { provide, type Ask, type Notify } from "../core/services";
import { connection, onTopic, pageId, popout } from "../core/socket";
import { uiOverlaysStrings as S } from "@kedalion/strings";
import { createConfirm, type Question } from "./confirm";
import { el } from "./dom";
import { openFileDialog } from "./filedialog";
import { createNotifications, type LogEntry } from "./notifications";
import { createErrorBar, createNotice, createToasts } from "./toasts";

export { TOAST_ERROR_MS, TOAST_INFO_MS, TOAST_MAX, NOTICE_MS, STARTUP_KEY } from "./toasts";
export { FILE_CAP } from "./filedialog";

type Wire = Omit<Question, "alt" | "input"> & { id: string; withdraw?: true; input?: "passphrase"; alt?: { label: string; danger?: boolean } | string };

function normalise(w: Wire): Question {
  const alt = typeof w.alt === "string" ? { label: w.alt } : w.alt;
  return { title: w.title, message: w.message, ok: w.ok, cancel: w.cancel, danger: w.danger, input: w.input, required: w.required, quit: w.quit, alt };
}

/** Mounts the toast stack, notice line, error bar, notifications panel, confirm dialog and file dialog; provides `notify` and `ask`. */
export function mountOverlays(root: HTMLElement): () => void {
  const host = el("div", "ov-host");
  const noticeNode = el("div", "ov-notice nc-banner");
  const errNode = el("div", "ov-errbar");
  const toastNode = el("div", "nc-toasts", { popover: "manual", "aria-live": "polite" });
  host.append(noticeNode, errNode, toastNode);
  root.append(host);

  const toasts = createToasts(toastNode);
  const notice = createNotice(noticeNode);
  const errors = createErrorBar(errNode);
  const confirms = createConfirm(root);
  let explorerPopped = false;
  const panel = createNotifications(root, (entry: LogEntry) => {
    if (entry.url) void rpc<RouteShape>("link.openExternal", { url: entry.url }).catch(() => {});
    else if (entry.path) {
      if (explorerPopped) void rpc<RouteShape>("window.popOut", { view: "explorer", path: entry.path }).catch(() => {});
      else go("explorer", { path: entry.path });
    }
  });

  const notify: Notify = {
    toast: (opts) => toasts.toast(opts),
    dismissToast: (key) => toasts.dismiss(key),
    notice: (text) => notice.notice(text),
    errorBar: (key, text, action) => errors.errorBar(key, text, action),
  };
  const ask: Ask = {
    confirm: (opts) => confirms.ask(opts),
    file: (opts) => openFileDialog(root, opts, (o) => confirms.ask(o)),
  };
  provide("notify", notify);
  provide("ask", ask);

  const offs: (() => void)[] = [];

  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (document.querySelector("dialog[open]")) return;
    if (toasts.closeNewest()) e.preventDefault();
  };
  document.addEventListener("keydown", onEscape);

  offs.push(
    onTopic("ui.confirm", (data) => {
      const w = data as Wire;
      if (!w || typeof w.id !== "string") return;
      if (w.withdraw) {
        confirms.withdraw(w.id);
        return;
      }
      confirms.show(w.id, normalise(w), (r) => {
        void rpc<RouteShape>("ui.answer", {
          page: pageId,
          id: w.id,
          ok: r.ok,
          ...(r.value !== undefined ? { value: r.value } : {}),
          ...(r.choice ? { choice: r.choice } : {}),
        }).catch(() => {});
      });
    }),
  );

  const sendFocus = (): void => {
    const focused = document.hasFocus() && document.visibilityState === "visible";
    void rpc<RouteShape>("ui.focus", { page: pageId, focused }).catch(() => {});
  };
  window.addEventListener("focus", sendFocus);
  window.addEventListener("blur", sendFocus);
  document.addEventListener("visibilitychange", sendFocus);
  offs.push(
    connection.subscribe((s) => {
      if (s === "open") sendFocus();
    }),
  );

  if (popout === undefined) {
    offs.push(onTopic("toast", (data) => panel.feed(data)));
    offs.push(
      onTopic("windows", (data) => {
        explorerPopped = Array.isArray(data) && data.some((w) => (w as { view?: unknown } | null)?.view === "explorer");
      }),
    );
    void rpc<RouteShape>("window.list", {})
      .then((r) => {
        explorerPopped = ((r as { windows?: { view?: unknown }[] }).windows ?? []).some((w) => w.view === "explorer");
      })
      .catch(() => {});
    offs.push(
      registerCommand({ id: "app.notifications", title: S.notificationsCommand, scope: "global", keys: ["Ctrl+Alt+N"], run: () => panel.toggle() }),
    );
  } else {
    panel.destroy();
  }

  return () => {
    for (const off of offs) off();
    window.removeEventListener("focus", sendFocus);
    window.removeEventListener("blur", sendFocus);
    document.removeEventListener("visibilitychange", sendFocus);
    document.removeEventListener("keydown", onEscape);
    toasts.destroy();
    notice.destroy();
    errors.destroy();
    confirms.destroy();
    panel.destroy();
    host.remove();
  };
}
