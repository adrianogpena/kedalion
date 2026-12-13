import { parseClientMsg, type ServerMsg } from "@kedalion/contract/browser-protocol";
import type { BrowserEvent, BrowserService } from "../types";
import { answerDialog, chooseSelect, handleInput } from "./input";
import type { HubHandle, HubViewport, ScreencastHub } from "./screencast";
import type { SocketLike } from "./socket-types";

export const TABS_COALESCE_MS = 100;

interface Viewer {
  ws: SocketLike;
  tab: string | undefined;
  visible: boolean;
  viewport: HubViewport | undefined;
  panes: { console: boolean; network: boolean };
  timer: ReturnType<typeof setTimeout> | undefined;
  hub: HubHandle | undefined;
  closed: boolean;
}

export interface Stream {
  open(ws: SocketLike): void;
  message(ws: SocketLike, data: string | ArrayBuffer | Uint8Array): void;
  close(ws: SocketLike): void;
  drain(ws: SocketLike): void;
  /** Number of connected viewers (tests). */
  viewers(): number;
  closeAll(): void;
}

export function createStream(service: () => BrowserService, hub: ScreencastHub, opts: { tabsMs?: number } = {}): Stream {
  const tabsMs = opts.tabsMs ?? TABS_COALESCE_MS;
  const viewers = new Map<SocketLike, Viewer>();
  let off: (() => void) | undefined;

  const sendMsg = (v: Viewer, msg: ServerMsg) => void v.ws.send(JSON.stringify(msg));
  const fail = (v: Viewer, e: unknown) => sendMsg(v, { type: "error", message: e instanceof Error ? e.message : String(e) });

  const publishShown = () => {
    const first = [...viewers.values()].find((v) => v.visible);
    service().setViewerShows(first?.tab ?? null);
  };

  const sendTabs = (v: Viewer) => {
    const svc = service();
    sendMsg(v, { type: "tabs", tabs: svc.tabInfos(), active: svc.active() });
  };

  const sendTabState = (v: Viewer) => {
    if (!v.tab) return;
    const svc = service();
    sendMsg(v, { type: "emulation", tab: v.tab, emulation: svc.emulation(v.tab) as Record<string, unknown> | null });
    const p = svc.pausedInfo(v.tab);
    sendMsg(v, { type: "paused", tab: v.tab, paused: p.paused, ...(p.reason ? { reason: p.reason } : {}) });
    const ev = svc.events(v.tab);
    sendMsg(v, { type: "preserve", tab: v.tab, on: !!ev && (ev.console.preserve || ev.network.preserve) });
  };

  const sendBacklog = (v: Viewer, which: "console" | "network") => {
    if (!v.tab) return;
    const tab = v.tab;
    sendMsg(v, { type: "logsCleared", tab, kind: which });
    const ev = service().events(tab);
    if (!ev) return;
    if (which === "console") for (const entry of ev.console.entries()) sendMsg(v, { type: "console", tab, entry });
    else for (const entry of ev.network.entries()) sendMsg(v, { type: "network", tab, entry });
  };

  const sendPendingDialog = (v: Viewer) => {
    if (!v.tab) return;
    const d = service().pendingDialog(v.tab);
    if (d) sendMsg(v, { type: "dialog", tab: v.tab, kind: d.kind, message: d.message, ...(d.defaultPrompt === undefined ? {} : { defaultPrompt: d.defaultPrompt }) });
  };

  const show = (v: Viewer, tab: string | undefined) => {
    if (v.tab === tab) return;
    v.tab = tab;
    if (v.timer) {
      clearTimeout(v.timer);
      v.timer = undefined;
    }
    sendTabs(v);
    sendTabState(v);
    sendPendingDialog(v);
    if (v.panes.console) sendBacklog(v, "console");
    if (v.panes.network) sendBacklog(v, "network");
    publishShown();
    v.hub?.refresh();
  };

  const scheduleTabs = (v: Viewer) => {
    if (v.timer) return;
    v.timer = setTimeout(() => {
      v.timer = undefined;
      if (!v.closed) sendTabs(v);
    }, tabsMs);
  };

  const onEvent = (e: BrowserEvent) => {
    for (const v of viewers.values()) {
      switch (e.type) {
        case "tabs":
          scheduleTabs(v);
          show(v, e.active);
          break;
        case "console":
          if (v.tab === e.tab && v.panes.console) sendMsg(v, { type: "console", tab: e.tab, entry: e.entry });
          break;
        case "network":
          if (v.tab === e.tab && v.panes.network) sendMsg(v, { type: "network", tab: e.tab, entry: e.entry });
          break;
        case "logsCleared":
          if (v.tab === e.tab && v.panes[e.kind]) sendMsg(v, e);
          break;
        case "preserve":
          if (v.tab === e.tab) sendMsg(v, e);
          break;
        default:
          sendMsg(v, e as ServerMsg);
      }
    }
    if (e.type === "emulation" || e.type === "tabs") hub.sync();
  };

  async function run(v: Viewer, raw: string): Promise<void> {
    const msg = parseClientMsg(raw);
    if (!msg) return;
    const svc = service();
    switch (msg.type) {
      case "visible":
        v.visible = msg.visible;
        if (msg.visible) sendPendingDialog(v);
        publishShown();
        v.hub?.refresh();
        return;
      case "viewport":
        v.viewport = { w: msg.w, h: msg.h, dpr: msg.dpr };
        v.hub?.refresh();
        return;
      case "panes": {
        const wasConsole = v.panes.console;
        const wasNetwork = v.panes.network;
        v.panes = { console: msg.console ?? v.panes.console, network: msg.network ?? v.panes.network };
        if (v.panes.console && !wasConsole) sendBacklog(v, "console");
        if (v.panes.network && !wasNetwork) sendBacklog(v, "network");
        return;
      }
      case "input":
        return handleInput(svc, msg.event, (e) => sendMsg(v, e as ServerMsg));
      case "activate":
        await svc.activate(msg.tab);
        show(v, msg.tab);
        return;
      case "selectChoice":
        return chooseSelect(svc, msg.id, msg.value);
      case "dialogAnswer":
        return answerDialog(svc, msg.tab, msg.accept, msg.text);
    }
  }

  return {
    open(ws) {
      const v: Viewer = { ws, tab: undefined, visible: false, viewport: undefined, panes: { console: false, network: false }, timer: undefined, hub: undefined, closed: false };
      viewers.set(ws, v);
      off ??= service().onEvent(onEvent);
      v.hub = hub.attach({
        send: (data) => void ws.send(data),
        bufferedAmount: () => ws.getBufferedAmount(),
        state: () => ({ tab: v.tab, visible: v.visible, viewport: v.viewport }),
      });
      service()
        .ready()
        .then(
          () => {
            if (v.closed) return;
            v.tab = service().active();
            sendTabs(v);
            sendTabState(v);
            sendPendingDialog(v);
            publishShown();
            v.hub?.refresh();
          },
          (e) => fail(v, e),
        );
    },
    message(ws, data) {
      const v = viewers.get(ws);
      if (!v || typeof data !== "string") return;
      void run(v, data).catch((e) => fail(v, e));
    },
    close(ws) {
      const v = viewers.get(ws);
      if (!v) return;
      v.closed = true;
      viewers.delete(ws);
      if (v.timer) clearTimeout(v.timer);
      v.hub?.detach();
      if (viewers.size === 0) {
        off?.();
        off = undefined;
        service().setViewerShows(null);
      } else publishShown();
    },
    drain(ws) {
      viewers.get(ws)?.hub?.drain();
    },
    viewers: () => viewers.size,
    closeAll() {
      for (const ws of [...viewers.keys()]) this.close(ws);
    },
  };
}
