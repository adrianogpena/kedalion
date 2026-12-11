import { AppError } from "@kedalion/contract";
import { encodeControl, MAX_TITLE, type ServerControl, type SessionInfo } from "@kedalion/contract/terminal-protocol";
import { spawnPty, type Pty, type PtyOptions } from "@kedalion/platform/pty";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/headless";

export type { SessionInfo };

export type ViewKind = "interactive" | "preview";

/** One viewer's end of a socket. `close` is also called when the session ends or a second interactive view replaces this one. */
export interface Sink {
  send(data: string | Uint8Array): void;
  bufferedAmount(): number;
  close(code: number, reason: string): void;
}

export interface CreateOptions {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  label: string;
  launcher?: string;
  meta?: Record<string, unknown>;
  profile?: string;
  shell?: string;
}

export interface SessionsOptions {
  spawn?: (argv: string[], opts: PtyOptions) => Pty;
  max?: number;
  now?: () => number;
  /** The `terminal.scrollback` setting, read when a session starts. */
  scrollback: () => number;
}

export interface Sessions {
  create(opts: CreateOptions): SessionInfo;
  attach(id: string, sink: Sink, view: ViewKind): void;
  detach(id: string, sink: Sink): void;
  write(id: string, data: string, sink?: Sink): void;
  resize(id: string, cols: number, rows: number, sink?: Sink): void;
  clear(id: string, sink?: Sink): void;
  close(id: string, sink?: Sink): void;
  list(): SessionInfo[];
  label(id: string, text: string): void;
  info(id: string): SessionInfo;
  cwdOf(id: string): string;
  closeAll(): void;
  /** The visible rows of the session's screen; undefined for an unknown id. */
  screenLines?(id: string): string[] | undefined;
  /** Fires once per session when its pty ends, before viewers are told; `info.exited` is the code. */
  onExit(cb: (info: SessionInfo, code: number | null) => void): () => void;
}

export const MAX_BUFFERED = 1024 * 1024;
export const BACKPRESSURE_CLOSE = 4001;
const MAX_CWD = 4096;
const MAX_LABEL = 80;
const MAX_META = 4096;

/** The local path of an OSC 7 `file://host/path` payload (Windows drive paths get backslashes), or null. */
export function cwdFromOsc7(data: string): string | null {
  if (!data.startsWith("file://") || data.length > MAX_CWD) return null;
  const rest = data.slice("file://".length);
  const slash = rest.search(/[/\\]/);
  if (slash < 0) return null;
  let path = rest.slice(slash);
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the raw text
  }
  if (/^[/\\][A-Za-z]:/.test(path)) path = path.slice(1).replace(/\//g, "\\");
  if (/^[A-Za-z]:$/.test(path)) path += "\\";
  return path && !path.includes("\0") ? path : null;
}

interface Viewer {
  sink: Sink;
  view: ViewKind;
  ready: boolean;
  exitSent: boolean;
}

interface Entry {
  id: string;
  cwd: string;
  createdAt: number;
  pty: Pty;
  term: Terminal;
  serializer: SerializeAddon;
  label: string;
  launcher?: string;
  meta?: Record<string, unknown>;
  profile?: string;
  shell?: string;
  running: boolean | undefined;
  cols: number;
  rows: number;
  exited: number | null | undefined;
  title: string;
  bells: number;
  lastOutputAt: number;
  viewers: Viewer[];
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const control = (msg: ServerControl) => encodeControl(msg);
const encoder = new TextEncoder();

function checkMeta(meta: Record<string, unknown> | undefined): void {
  if (meta !== undefined && JSON.stringify(meta).length > MAX_META) {
    throw new AppError("invalid", "terminalMeta", "Session metadata is too large");
  }
}

export function createSessions({ spawn = spawnPty, max = 100, now = Date.now, scrollback }: SessionsOptions): Sessions {
  const entries = new Map<string, Entry>();
  const exitListeners = new Set<(info: SessionInfo, code: number | null) => void>();

  const must = (id: string): Entry => {
    const e = entries.get(id);
    if (!e) throw new AppError("notfound", "terminalSession", "No such terminal session");
    return e;
  };

  const interactive = (e: Entry) => e.viewers.find((v) => v.view === "interactive");
  const isInteractive = (e: Entry, sink?: Sink) => (sink ? interactive(e)?.sink === sink : true);

  function removeViewer(e: Entry, viewer: Viewer): void {
    e.viewers = e.viewers.filter((v) => v !== viewer);
    if (e.exited !== undefined && e.viewers.length === 0) close(e.id);
  }

  function deliver(e: Entry, v: Viewer, data: string | Uint8Array): void {
    if (v.sink.bufferedAmount() > MAX_BUFFERED) {
      e.viewers = e.viewers.filter((x) => x !== v);
      v.sink.close(BACKPRESSURE_CLOSE, "backpressure");
      if (e.exited !== undefined && e.viewers.length === 0) close(e.id);
      return;
    }
    v.sink.send(data);
  }

  function broadcast(e: Entry, data: string | Uint8Array): void {
    for (const v of [...e.viewers]) if (v.ready) deliver(e, v, data);
  }

  function reapExited(): void {
    for (const e of [...entries.values()]) if (e.exited !== undefined && e.viewers.length === 0) close(e.id);
  }

  const info = (e: Entry): SessionInfo => ({
    id: e.id,
    label: e.label,
    launcher: e.launcher,
    meta: e.meta,
    cwd: e.cwd,
    profile: e.profile,
    shell: e.shell,
    running: e.running,
    cols: e.cols,
    rows: e.rows,
    createdAt: e.createdAt,
    exited: e.exited,
    title: e.title,
    bells: e.bells,
    lastOutputAt: e.lastOutputAt,
    viewers: { interactive: !!interactive(e), previews: e.viewers.filter((v) => v.view === "preview").length },
  });

  function create(opts: CreateOptions): SessionInfo {
    if (entries.size >= max) reapExited();
    if (entries.size >= max) throw new AppError("invalid", "terminalLimit", "Too many terminal sessions", { max });
    checkMeta(opts.meta);
    const pty = spawn(opts.argv, { cwd: opts.cwd, env: opts.env, cols: opts.cols, rows: opts.rows });
    const term = new Terminal({ cols: opts.cols, rows: opts.rows, scrollback: scrollback(), allowProposedApi: true });
    const serializer = new SerializeAddon();
    term.loadAddon(serializer);
    const createdAt = now();
    const e: Entry = {
      id: randomId(),
      cwd: opts.cwd,
      createdAt,
      pty,
      term,
      serializer,
      label: opts.label.slice(0, MAX_LABEL),
      launcher: opts.launcher,
      meta: opts.meta,
      profile: opts.profile,
      shell: opts.shell,
      running: undefined,
      cols: opts.cols,
      rows: opts.rows,
      exited: undefined,
      title: "",
      bells: 0,
      lastOutputAt: createdAt,
      viewers: [],
    };
    entries.set(e.id, e);

    term.onData((reply) => {
      if (!interactive(e) && e.exited === undefined) pty.write(reply);
    });
    term.onTitleChange((raw) => {
      e.title = raw.slice(0, MAX_TITLE);
      broadcast(e, control({ type: "title", title: e.title }));
    });
    term.onBell(() => {
      e.bells++;
    });
    term.parser.registerOscHandler(7, (data) => {
      const cwd = cwdFromOsc7(data);
      if (cwd) e.cwd = cwd;
      return true;
    });
    term.parser.registerOscHandler(133, (data) => {
      const kind = data.split(";")[0];
      if (kind === "C") e.running = true;
      else if (kind === "D") e.running = false;
      return false;
    });

    pty.onData((data) => {
      e.lastOutputAt = now();
      const bytes = encoder.encode(data);
      try {
        term.write(data, () => broadcast(e, bytes));
      } catch {
        close(e.id);
      }
    });
    pty.onExit((code) => {
      if (e.exited !== undefined) return;
      e.exited = code;
      for (const cb of [...exitListeners]) {
        try {
          cb(info(e), code);
        } catch {
          // a listener must not break the session
        }
      }
      term.write("", () => {
        const frame = control({ type: "exit", code });
        for (const v of [...e.viewers]) {
          if (v.ready && !v.exitSent) deliver(e, v, frame);
          v.exitSent = true;
        }
      });
    });
    return info(e);
  }

  function attach(id: string, sink: Sink, view: ViewKind): void {
    const e = must(id);
    if (view === "interactive") {
      const prev = interactive(e);
      if (prev) {
        e.viewers = e.viewers.filter((v) => v !== prev);
        prev.sink.close(1000, "replaced");
      }
    }
    sink.send(control({ type: "hello", session: e.id, cols: e.cols, rows: e.rows }));
    const viewer: Viewer = { sink, view, ready: false, exitSent: false };
    e.viewers.push(viewer);
    e.term.write("", () => {
      if (!e.viewers.includes(viewer)) return;
      sink.send(encoder.encode(e.serializer.serialize()));
      if (e.title) sink.send(control({ type: "title", title: e.title }));
      if (e.exited !== undefined) {
        sink.send(control({ type: "exit", code: e.exited }));
        viewer.exitSent = true;
      }
      viewer.ready = true;
    });
  }

  function detach(id: string, sink: Sink): void {
    const e = entries.get(id);
    if (!e) return;
    const v = e.viewers.find((x) => x.sink === sink);
    if (v) removeViewer(e, v);
  }

  function write(id: string, data: string, sink?: Sink): void {
    const e = entries.get(id);
    if (!e || e.exited !== undefined || !isInteractive(e, sink)) return;
    e.pty.write(data);
  }

  function resize(id: string, cols: number, rows: number, sink?: Sink): void {
    const e = entries.get(id);
    if (!e || e.exited !== undefined || !isInteractive(e, sink)) return;
    e.cols = cols;
    e.rows = rows;
    e.pty.resize(cols, rows);
    e.term.resize(cols, rows);
  }

  function clear(id: string, sink?: Sink): void {
    const e = entries.get(id);
    if (!e || !isInteractive(e, sink)) return;
    e.term.write("", () => e.term.clear());
  }

  function close(id: string, sink?: Sink): void {
    const e = entries.get(id);
    if (!e) return;
    if (sink && !isInteractive(e, sink)) return;
    entries.delete(id);
    if (e.exited === undefined) e.pty.kill();
    const viewers = e.viewers;
    e.viewers = [];
    for (const v of viewers) v.sink.close(1000, "closed");
    e.term.dispose();
  }

  return {
    create,
    attach,
    detach,
    write,
    resize,
    clear,
    close,
    list: () => [...entries.values()].map(info),
    label(id, text) {
      must(id).label = text.slice(0, MAX_LABEL);
    },
    info: (id) => info(must(id)),
    cwdOf: (id) => must(id).cwd,
    screenLines(id) {
      const e = entries.get(id);
      if (!e) return undefined;
      const buf = e.term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < e.term.rows; i++) lines.push(buf.getLine(buf.baseY + i)?.translateToString(true) ?? "");
      return lines;
    },
    onExit(cb) {
      exitListeners.add(cb);
      return () => {
        exitListeners.delete(cb);
      };
    },
    closeAll() {
      for (const id of [...entries.keys()]) close(id);
    },
  };
}
