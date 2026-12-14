// g5: the control socket: topic subscriptions (core TopicBus), page registration and server-asks-page frames (conventions.md, app.md L178-195, L210-212).
import { randomBytes } from "node:crypto";
import type { Connection, SocketUpgrade } from "@kedalion/core";
import type { App } from "./types";

export const CONTROL_SOCKET_PATH = "/api/socket";

export interface ControlData {
  kind: "control";
  id: string;
}

export interface ControlSocketLike {
  data: unknown;
  send(data: string): unknown;
  close(code?: number, reason?: string): void;
}

export interface Pages {
  upgrade: SocketUpgrade;
  handler: {
    open(ws: ControlSocketLike): void;
    message(ws: ControlSocketLike, data: string | ArrayBuffer | Uint8Array): void;
    close(ws: ControlSocketLike): void;
  };
}

interface Link {
  ws: ControlSocketLike;
  conn: Connection;
  page?: string;
  popout?: string;
}

interface Ask {
  /** page -> waiting for its reply. */
  waiting: Set<string>;
  answers: Map<string, unknown>;
  done(): void;
}

const MAX_PAGE_ID = 100;
const MAX_FRAME = 1_000_000;

export function isControlData(data: unknown): data is ControlData {
  return data !== null && typeof data === "object" && (data as { kind?: unknown }).kind === "control";
}

export function createPages(app: App): Pages {
  const links = new Map<string, Link>();
  const byPage = new Map<string, Link>();
  const asks = new Map<string, Ask>();
  const log = app.log("pages");

  const sendTo = (link: Link, frame: unknown) => {
    try {
      link.ws.send(JSON.stringify(frame));
    } catch (e) {
      log.error(`control send failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  function dropPage(link: Link): void {
    const page = link.page;
    if (page === undefined) return;
    link.page = undefined;
    if (byPage.get(page) === link) {
      byPage.delete(page);
      app.confirm.disconnectPage(page);
    }
    for (const ask of [...asks.values()]) {
      if (ask.waiting.delete(page) && ask.waiting.size === 0) ask.done();
    }
  }

  function hello(link: Link, frame: Record<string, unknown>): void {
    const page = frame.page;
    if (typeof page !== "string" || page === "" || page.length > MAX_PAGE_ID) return;
    if (link.page !== undefined) return;
    const previous = byPage.get(page);
    if (previous && previous !== link) {
      dropPage(previous);
      try {
        previous.ws.close(1000, "replaced");
      } catch {}
    }
    link.page = page;
    if (typeof frame.popout === "string" && frame.popout !== "") link.popout = frame.popout;
    byPage.set(page, link);
    app.confirm.connectPage(page, { popout: link.popout !== undefined });
  }

  function reply(link: Link, frame: Record<string, unknown>): void {
    const id = frame.id;
    if (typeof id !== "string" || link.page === undefined) return;
    const ask = asks.get(id);
    if (!ask?.waiting.has(link.page)) return;
    ask.waiting.delete(link.page);
    ask.answers.set(link.page, frame.value);
    if (ask.waiting.size === 0) ask.done();
  }

  app.host.deliver = (page, message) => {
    const link = byPage.get(page);
    if (link) sendTo(link, { topic: "ui.confirm", data: message });
  };

  app.host.pages = () => [...byPage.entries()].map(([page, l]) => (l.popout === undefined ? { page } : { page, popout: l.popout }));

  app.host.askPages = (topic, data, timeoutMs, page) =>
    new Promise((resolve) => {
      const answers = new Map<string, unknown>();
      const targets = [...byPage.entries()].filter(([id]) => page === undefined || id === page);
      if (targets.length === 0) return resolve(answers);
      const id = randomBytes(8).toString("hex");
      const timer = setTimeout(() => ask.done(), timeoutMs);
      const ask: Ask = {
        waiting: new Set(targets.map(([page]) => page)),
        answers,
        done() {
          clearTimeout(timer);
          if (!asks.delete(id)) return;
          resolve(answers);
        },
      };
      asks.set(id, ask);
      const body = data !== null && typeof data === "object" ? (data as Record<string, unknown>) : { value: data };
      for (const [, link] of targets) sendTo(link, { topic, data: { id, ...body } });
    });

  const upgrade: SocketUpgrade = (req, server) => {
    const ok = (server as { upgrade(req: Request, opts: { data: ControlData }): boolean }).upgrade(req, {
      data: { kind: "control", id: randomBytes(8).toString("hex") },
    });
    return ok ? undefined : new Response("Upgrade failed.", { status: 400 });
  };

  return {
    upgrade,
    handler: {
      open(ws) {
        const data = ws.data as ControlData;
        const link: Link = { ws, conn: app.bus.connect((frame) => void ws.send(frame)) };
        links.set(data.id, link);
      },
      message(ws, data) {
        const link = links.get((ws.data as ControlData).id);
        if (!link || typeof data !== "string" || data.length > MAX_FRAME) return;
        let frame: unknown;
        try {
          frame = JSON.parse(data);
        } catch {
          return;
        }
        const op = frame !== null && typeof frame === "object" ? (frame as { op?: unknown }).op : undefined;
        if (op === "hello") hello(link, frame as Record<string, unknown>);
        else if (op === "reply") reply(link, frame as Record<string, unknown>);
        else link.conn.message(data);
      },
      close(ws) {
        const id = (ws.data as ControlData).id;
        const link = links.get(id);
        if (!link) return;
        links.delete(id);
        link.conn.close();
        dropPage(link);
      },
    },
  };
}
