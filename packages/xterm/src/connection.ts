import { TERMINAL_SOCKET_PATH, decodeServerMessage, encodeControl, type ClientControl, type ServerControl } from "@kedalion/contract/terminal-protocol";

export type ConnectionStatus = "connecting" | "open" | "reconnecting" | "ended" | "detached" | "exited" | "closed";

export type SocketLike = {
  binaryType: string;
  readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};

export type ConnectionDeps = {
  open(): Promise<{ session: string; ticket: string }>;
  createSocket(url: string): SocketLike;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Where the socket lives; default is derived from the page location. */
  baseUrl?: string;
};

export type ConnectionHandlers = {
  onOutput(data: Uint8Array): void;
  onHello(msg: Extract<ServerControl, { type: "hello" }>): void;
  onExit(code: number | null): void;
  onTitle(title: string): void;
  onStatus(status: ConnectionStatus): void;
};

export const backoffMs = (attempt: number): number => Math.min(5000, 500 * 2 ** attempt);

const OPEN = 1;

export type Connection = {
  start(): void;
  /** Retry after `detached` or `exited` (a new open). */
  retry(): void;
  /** False when the input was discarded (not connected). */
  sendInput(data: Uint8Array): boolean;
  sendControl(msg: ClientControl): boolean;
  status(): ConnectionStatus;
  session(): string | undefined;
  /** Closes the socket only; the shell keeps running. */
  destroy(): void;
};

export function socketUrl(ticket: string, baseUrl?: string): string {
  const loc = (globalThis as { location?: { protocol: string; host: string } }).location;
  const base = baseUrl ?? `${loc?.protocol === "https:" ? "wss:" : "ws:"}//${loc?.host ?? "localhost"}`;
  return `${base}${TERMINAL_SOCKET_PATH}?t=${encodeURIComponent(ticket)}`;
}

export function createConnection(deps: ConnectionDeps, h: ConnectionHandlers): Connection {
  let status: ConnectionStatus = "connecting";
  let socket: SocketLike | undefined;
  let attempt = 0;
  let timer: unknown;
  let destroyed = false;
  let exited = false;
  let session: string | undefined;
  let generation = 0;

  const setStatus = (s: ConnectionStatus) => {
    if (status === s) return;
    status = s;
    h.onStatus(s);
  };

  const closeOrphan = (ticket: string) => {
    try {
      const orphan = deps.createSocket(socketUrl(ticket, deps.baseUrl));
      orphan.onopen = () => {
        orphan.send(encodeControl({ type: "close" }));
        orphan.close(1000);
      };
      orphan.onerror = () => {};
    } catch {
      // nothing more to do for an orphan
    }
  };

  const schedule = (ms: number) => {
    if (destroyed) return;
    if (timer !== undefined) deps.clearTimer(timer);
    timer = deps.setTimer(() => {
      timer = undefined;
      connect();
    }, ms);
  };

  const failAndBackoff = () => {
    setStatus("reconnecting");
    const ms = backoffMs(attempt);
    attempt += 1;
    schedule(ms);
  };

  function connect() {
    if (destroyed) return;
    const gen = ++generation;
    exited = false;
    if (status !== "reconnecting") setStatus(attempt === 0 && !session ? "connecting" : "reconnecting");
    deps.open().then(
      ({ session: id, ticket }) => {
        if (destroyed) {
          closeOrphan(ticket);
          return;
        }
        if (gen !== generation) return;
        session = id;
        let sock: SocketLike;
        try {
          sock = deps.createSocket(socketUrl(ticket, deps.baseUrl));
        } catch {
          failAndBackoff();
          return;
        }
        sock.binaryType = "arraybuffer";
        socket = sock;
        sock.onmessage = (ev) => {
          if (sock !== socket) return;
          const msg = decodeServerMessage(ev.data as string | ArrayBuffer | Uint8Array);
          if (!msg) return;
          if (msg.kind === "output") return h.onOutput(msg.data);
          const c = msg.msg;
          if (c.type === "hello") {
            attempt = 0;
            session = c.session;
            setStatus("open");
            h.onHello(c);
          } else if (c.type === "exit") {
            exited = true;
            setStatus("exited");
            h.onExit(c.code);
          } else if (c.type === "title") h.onTitle(c.title);
        };
        sock.onerror = () => {};
        sock.onclose = (ev) => {
          if (sock !== socket) return;
          socket = undefined;
          if (destroyed) return;
          if (exited) return;
          if (ev.code === 4001) {
            setStatus("reconnecting");
            schedule(0);
          } else if (ev.code === 1008) setStatus("ended");
          else if (ev.code === 1000) setStatus("detached");
          else failAndBackoff();
        };
      },
      () => {
        if (destroyed || gen !== generation) return;
        failAndBackoff();
      },
    );
  }

  return {
    start() {
      attempt = 0;
      connect();
    },
    retry() {
      if (destroyed) return;
      attempt = 0;
      session = undefined;
      if (status === "detached" || status === "exited" || status === "ended") setStatus("connecting");
      connect();
    },
    sendInput(data) {
      if (status !== "open" || !socket || socket.readyState !== OPEN) return false;
      socket.send(data);
      return true;
    },
    sendControl(msg) {
      if (!socket || socket.readyState !== OPEN || (status !== "open" && status !== "exited")) return false;
      socket.send(encodeControl(msg));
      return true;
    },
    status: () => status,
    session: () => session,
    destroy() {
      destroyed = true;
      generation += 1;
      if (timer !== undefined) deps.clearTimer(timer);
      const s = socket;
      socket = undefined;
      if (s) {
        s.onmessage = null;
        s.onclose = null;
        try {
          s.close(1000);
        } catch {
          // already closed
        }
      }
    },
  };
}
