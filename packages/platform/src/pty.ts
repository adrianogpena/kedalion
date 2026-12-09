import { killTree } from "./process";

export interface Pty {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** The first subscriber gets the output queued so far. Returns an unsubscribe function. */
  onData(cb: (data: string) => void): () => void;
  /** Late subscribers get the exit code replayed; null when the exit promise rejected. */
  onExit(cb: (code: number | null) => void): () => void;
  kill(): void;
}

export interface PtyOptions {
  cwd?: string;
  /** The complete environment; never merged with `process.env`. */
  env: Record<string, string>;
  cols: number;
  rows: number;
}

function withTermDefaults(env: Record<string, string>): Record<string, string> {
  const out = { ...env };
  const has = (name: string) => Object.keys(out).some((k) => k.toUpperCase() === name);
  if (!has("TERM")) out.TERM = "xterm-256color";
  if (!has("COLORTERM")) out.COLORTERM = "truecolor";
  return out;
}

/** Starts `argv` on a pseudo-terminal (ConPTY on Windows, openpty elsewhere). */
export function spawnPty(argv: string[], opts: PtyOptions): Pty {
  const decoder = new TextDecoder();
  const dataSubs = new Set<(data: string) => void>();
  const exitSubs = new Set<(code: number | null) => void>();
  let queue: string[] | null = [];
  let exited = false;
  let exitCode: number | null = null;
  let closed = false;

  const proc = Bun.spawn(argv, {
    cwd: opts.cwd,
    env: withTermDefaults(opts.env),
    windowsHide: true,
    terminal: {
      cols: opts.cols,
      rows: opts.rows,
      data: (_t, chunk) => {
        const text = decoder.decode(chunk, { stream: true });
        if (text === "") return;
        if (queue) queue.push(text);
        else for (const cb of [...dataSubs]) cb(text);
      },
    },
  });

  const closeTerminal = () => {
    closed = true;
    try {
      proc.terminal?.close();
    } catch {
      // already closed
    }
  };

  proc.exited.then(
    (code) => finish(code),
    () => finish(null),
  );

  function finish(code: number | null): void {
    if (exited) return;
    exited = true;
    exitCode = code;
    closed = true;
    for (const cb of [...exitSubs]) cb(code);
    const timer = setTimeout(closeTerminal, 200);
    timer.unref?.();
  }

  return {
    pid: proc.pid,
    write(data) {
      if (closed) return;
      try {
        proc.terminal?.write(data);
      } catch {
        // terminal gone
      }
    },
    resize(cols, rows) {
      if (closed) return;
      try {
        proc.terminal?.resize(cols, rows);
      } catch {
        // terminal gone
      }
    },
    onData(cb) {
      dataSubs.add(cb);
      if (queue) {
        const pending = queue;
        queue = null;
        for (const text of pending) cb(text);
      }
      return () => void dataSubs.delete(cb);
    },
    onExit(cb) {
      if (exited) {
        cb(exitCode);
        return () => {};
      }
      exitSubs.add(cb);
      return () => void exitSubs.delete(cb);
    },
    kill() {
      if (!exited) killTree(proc.pid);
      closeTerminal();
    },
  };
}
