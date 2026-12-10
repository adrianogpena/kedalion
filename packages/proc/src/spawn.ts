import { spawn as nodeSpawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { killTree, killTreeSync } from "@kedalion/platform/process";
import { assertNotBatch } from "./run";

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  detached?: boolean;
  /** Starts the child as leader of its own process group (POSIX), so a tree kill reaches its children. */
  processGroup?: boolean;
  /** Per fd: "pipe" or "ignore"; default three pipes. Extra entries (fd 3, 4, ...) are pipes read/written through `Child.stdio`. */
  stdio?: ("pipe" | "ignore")[];
}

/** Text output of a child: subscribe with `onData`, or iterate (not both). */
export interface Output extends AsyncIterable<string> {
  onData(cb: (text: string) => void): () => void;
}

export type ExitListener = (code: number | null, signal: NodeJS.Signals | null) => void;

export interface Child {
  readonly pid: number | undefined;
  readonly stdout: Output;
  readonly stderr: Output;
  /** Raw node streams by fd index (null when ignored). */
  readonly stdio: readonly (Readable | Writable | null)[];
  /** Set when the program could not start (the exit event then reports code null). */
  readonly error: Error | undefined;
  /** Fires once; a subscriber added after the exit is called right away with the same values. */
  onExit(cb: ExitListener): () => void;
  /** Kills the child and everything it started; resolves after the exit event. */
  kill(): Promise<void>;
  killSync(): void;
  write(data: string | Uint8Array): void;
  endInput(): void;
}

const EMPTY: Output = {
  onData: () => () => {},
  [Symbol.asyncIterator]: async function* () {},
};

function output(stream: Readable | null | undefined): Output {
  if (!stream) return EMPTY;
  stream.setEncoding("utf8");
  stream.on("error", () => {});
  return {
    onData(cb) {
      const handler = (chunk: string) => cb(chunk);
      stream.on("data", handler);
      return () => {
        stream.off("data", handler);
      };
    },
    [Symbol.asyncIterator]() {
      return (stream as AsyncIterable<string>)[Symbol.asyncIterator]();
    },
  };
}

/** Starts a long-lived child with piped, streamed output. Never uses a shell. */
export function spawn(cmd: string, args: readonly string[] = [], opts: SpawnOptions = {}): Child {
  assertNotBatch(cmd);
  const posix = process.platform !== "win32";
  const child = nodeSpawn(cmd, [...args], {
    cwd: opts.cwd,
    env: opts.env as NodeJS.ProcessEnv | undefined,
    shell: false,
    windowsHide: true,
    detached: opts.detached === true || (opts.processGroup === true && posix),
    stdio: opts.stdio ?? ["pipe", "pipe", "pipe"],
  });
  const stdout = output(child.stdout);
  const stderr = output(child.stderr);
  child.stdin?.on("error", () => {});
  for (const s of child.stdio) s?.on("error", () => {});

  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let spawnError: Error | undefined;
  const listeners = new Set<ExitListener>();
  const fire = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exited) return;
    exited = { code, signal };
    for (const cb of [...listeners]) cb(code, signal);
    listeners.clear();
  };
  child.on("error", (e) => {
    spawnError = e;
    if (child.pid === undefined) fire(null, null);
  });
  child.on("exit", (code, signal) => fire(code, signal));

  const onExit = (cb: ExitListener) => {
    if (exited) {
      cb(exited.code, exited.signal);
      return () => {};
    }
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  };

  return {
    get pid() {
      return child.pid;
    },
    stdout,
    stderr,
    stdio: child.stdio as readonly (Readable | Writable | null)[],
    get error() {
      return spawnError;
    },
    onExit,
    kill() {
      return new Promise<void>((resolve) => {
        if (exited || child.pid === undefined) {
          resolve();
          return;
        }
        onExit(() => resolve());
        killTree(child.pid);
      });
    },
    killSync() {
      if (child.pid !== undefined && !exited) killTreeSync(child.pid);
    },
    write(data) {
      child.stdin?.write(data);
    },
    endInput() {
      child.stdin?.end();
    },
  };
}
