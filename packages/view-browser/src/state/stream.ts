import type { ClientMsg, ServerMsg } from "@kedalion/contract/browser-protocol";
import { signal, type Signal } from "../../../ui/src/core/signal";
import { call as realCall, type BrowserCall } from "../api";

export type StreamState = "connecting" | "open" | "disconnected";

export const BACKOFF_START_MS = 1000;
export const BACKOFF_MAX_MS = 15000;
const FRAME_HEADER_BYTES = 4;

const SERVER_TYPES = new Set([
  "tabs",
  "console",
  "network",
  "logsCleared",
  "preserve",
  "dialog",
  "fileChooser",
  "select",
  "download",
  "emulation",
  "clipboard",
  "contextmenu",
  "paused",
  "notice",
  "error",
]);

/** A JSON server message of a known type, else null (unknown types are ignored). */
export function parseServerText(raw: string): ServerMsg | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const type = (v as { type?: unknown }).type;
  return typeof type === "string" && SERVER_TYPES.has(type) ? (v as ServerMsg) : null;
}

/** Binary frame = u32 big-endian sequence + JPEG. */
export function decodeFrameBytes(data: ArrayBuffer | ArrayBufferView): { seq: number; jpeg: Uint8Array } | null {
  const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  if (bytes.length <= FRAME_HEADER_BYTES) return null;
  const seq = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
  return { seq, jpeg: bytes.subarray(FRAME_HEADER_BYTES) };
}

/** The part of a WebSocket the stream uses. */
export interface StreamSocket {
  binaryType: string;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface StreamDeps {
  call?: BrowserCall;
  WebSocket?: new (url: string) => StreamSocket;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  /** The socket url for a ticket; default from `location`. */
  url?: (ticket: string) => string;
}

export interface BrowserStream {
  state: Signal<StreamState>;
  send(msg: ClientMsg): void;
  /** Drops the backoff wait and connects now; nothing while the socket is open or connecting. */
  reconnect(): void;
  onMessage(fn: (msg: ServerMsg) => void): () => void;
  onFrame(fn: (jpeg: Uint8Array, seq: number) => void): () => void;
  /** Called when a stream ticket request fails (the browser may be unavailable). */
  onTicketError(fn: (error: unknown) => void): () => void;
  dispose(): void;
}

function defaultUrl(ticket: string): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}/api/browser/stream?t=${encodeURIComponent(ticket)}`;
}

export function createStream(deps: StreamDeps = {}): BrowserStream {
  const call = deps.call ?? realCall;
  const Ctor = deps.WebSocket ?? (globalThis.WebSocket as unknown as new (url: string) => StreamSocket);
  const setT = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const urlFor = deps.url ?? defaultUrl;

  const state = signal<StreamState>("connecting");
  const messageFns = new Set<(msg: ServerMsg) => void>();
  const frameFns = new Set<(jpeg: Uint8Array, seq: number) => void>();
  const ticketErrFns = new Set<(e: unknown) => void>();
  let sock: StreamSocket | undefined;
  let timer: unknown;
  let attempt = 0;
  let generation = 0;
  let disposed = false;
  let lastSeq = -1;
  let visible: ClientMsg | undefined;
  let viewport: ClientMsg | undefined;
  let panes: ClientMsg | undefined;
  // The server sends the logs backlog only for a viewer that has a tab, so `panes` waits for the socket's first `tabs`.
  let hasTabs = false;

  function rawSend(msg: ClientMsg): void {
    if (sock && state.get() === "open") sock.send(JSON.stringify(msg));
  }

  function retry(): void {
    state.set("disconnected");
    const delay = Math.min(BACKOFF_START_MS * 2 ** attempt, BACKOFF_MAX_MS);
    attempt++;
    timer = setT(() => {
      timer = undefined;
      void open();
    }, delay);
  }

  async function open(): Promise<void> {
    if (disposed) return;
    const gen = ++generation;
    state.set("connecting");
    let ticket: string;
    try {
      ticket = (await call("stream.ticket", {})).ticket;
    } catch (e) {
      if (disposed || gen !== generation) return;
      for (const fn of [...ticketErrFns]) fn(e);
      retry();
      return;
    }
    if (disposed || gen !== generation) return;
    const s = new Ctor(urlFor(ticket));
    s.binaryType = "arraybuffer";
    sock = s;
    s.onopen = () => {
      if (sock !== s || disposed) return;
      attempt = 0;
      lastSeq = -1;
      hasTabs = false;
      state.set("open");
      if (visible) rawSend(visible);
      if (viewport) rawSend(viewport);
    };
    s.onmessage = (ev) => {
      if (sock !== s) return;
      const data = ev.data;
      if (typeof data === "string") {
        const msg = parseServerText(data);
        if (!msg) return;
        for (const fn of [...messageFns]) fn(msg);
        if (msg.type === "tabs" && !hasTabs) {
          hasTabs = true;
          if (panes) rawSend(panes);
        }
        return;
      }
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const f = decodeFrameBytes(data as ArrayBuffer | ArrayBufferView);
        if (!f || f.seq < lastSeq) return;
        lastSeq = f.seq;
        for (const fn of [...frameFns]) fn(f.jpeg, f.seq);
      }
    };
    s.onclose = () => {
      if (sock !== s) return;
      sock = undefined;
      if (!disposed) retry();
    };
  }

  void open();

  return {
    state,
    send(msg) {
      if (msg.type === "visible") visible = msg;
      else if (msg.type === "viewport") viewport = msg;
      else if (msg.type === "panes") {
        panes = msg;
        if (!hasTabs) return;
      }
      rawSend(msg);
    },
    reconnect() {
      if (disposed || timer === undefined) return;
      clearT(timer);
      timer = undefined;
      attempt = 0;
      void open();
    },
    onMessage(fn) {
      messageFns.add(fn);
      return () => void messageFns.delete(fn);
    },
    onFrame(fn) {
      frameFns.add(fn);
      return () => void frameFns.delete(fn);
    },
    onTicketError(fn) {
      ticketErrFns.add(fn);
      return () => void ticketErrFns.delete(fn);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      if (timer !== undefined) clearT(timer);
      timer = undefined;
      const s = sock;
      sock = undefined;
      if (s) {
        s.onopen = s.onmessage = s.onclose = null;
        s.close();
      }
      messageFns.clear();
      frameFns.clear();
      ticketErrFns.clear();
      state.set("disconnected");
    },
  };
}
