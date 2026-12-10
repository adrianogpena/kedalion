import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";
import { AppError } from "@kedalion/contract";

export interface Transport {
  send(text: string): void;
  /** Several listeners are allowed; each gets every message. */
  onMessage(cb: (text: string) => void): void;
  /** Fires once; a listener added after the close is called right away. */
  onClose(cb: () => void): void;
  close(): void;
}

function emitter() {
  const messages: Array<(text: string) => void> = [];
  const closers: Array<() => void> = [];
  let closed = false;
  return {
    messages,
    get closed() {
      return closed;
    },
    onMessage(cb: (text: string) => void) {
      messages.push(cb);
    },
    onClose(cb: () => void) {
      if (closed) cb();
      else closers.push(cb);
    },
    message(text: string) {
      for (const cb of [...messages]) cb(text);
    },
    close() {
      if (closed) return false;
      closed = true;
      for (const cb of closers.splice(0)) cb();
      return true;
    },
  };
}

/** NUL-terminated JSON both ways over the two extra pipe handles of the browser (`write` = the one it reads, `read` = the one it writes). */
export function pipeTransport(write: Writable, read: Readable): Transport {
  const ev = emitter();
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  read.on("data", (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let at = buffer.indexOf("\0");
    while (at >= 0) {
      const text = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (text) ev.message(text);
      at = buffer.indexOf("\0");
    }
  });
  const gone = () => ev.close();
  read.on("end", gone);
  read.on("close", gone);
  read.on("error", gone);
  write.on("close", gone);
  write.on("error", gone);
  return {
    send(text) {
      if (ev.closed) return;
      write.write(`${text}\0`);
    },
    onMessage: ev.onMessage,
    onClose: ev.onClose,
    close() {
      write.destroy();
      read.destroy();
      ev.close();
    },
  };
}

/** Opens a DevTools WebSocket; rejects with `cdp_connect` when it cannot connect. */
export function wsTransport(url: string, WebSocketImpl?: new (url: string) => WebSocket): Promise<Transport> {
  const Impl = WebSocketImpl ?? WebSocket;
  const ws = new Impl(url);
  const ev = emitter();
  ws.addEventListener("message", (m: MessageEvent) => ev.message(String(m.data)));
  ws.addEventListener("close", () => ev.close());
  const transport: Transport = {
    send: (text) => ws.send(text),
    onMessage: ev.onMessage,
    onClose: ev.onClose,
    close() {
      try {
        ws.close();
      } catch {
        // already closed
      }
      ev.close();
    },
  };
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(transport));
    ws.addEventListener("error", () => reject(new AppError("internal", "cdp_connect", "Could not connect to the browser")));
  });
}
