import { spawn } from "node:child_process";
import { AppError } from "../../contract/src/errors";
import { killTree } from "@kedalion/platform/process";

export const DEFAULT_CAP = 16 * 1024 * 1024;

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Milliseconds; the process tree is killed when it runs longer. No limit when omitted. */
  timeout?: number;
  /** Bytes kept per stream; reaching it kills the tree and sets `capped`. Default 16 MiB. */
  cap?: number;
  input?: string | Uint8Array;
  signal?: AbortSignal;
}

export interface RunResult {
  /** Exit code; null when killed by a signal or never started. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  capped: boolean;
  aborted: boolean;
}

const BATCH = /\.(cmd|bat)$/i;

export function assertNotBatch(cmd: string): void {
  if (BATCH.test(cmd)) throw new AppError("invalid", "shellNotAllowed", "Batch files are not run.");
}

/** Runs a program with an argv (never a shell) and collects its output. Rejects only on a spawn failure. */
export function run(cmd: string, args: readonly string[] = [], opts: RunOptions = {}): Promise<RunResult> {
  const cap = opts.cap ?? DEFAULT_CAP;
  return new Promise<RunResult>((resolve, reject) => {
    assertNotBatch(cmd);
    if (opts.signal?.aborted) {
      resolve({ code: null, stdout: "", stderr: "", timedOut: false, capped: false, aborted: true });
      return;
    }
    const child = spawn(cmd, [...args], {
      cwd: opts.cwd,
      env: opts.env as NodeJS.ProcessEnv | undefined,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const size = { out: 0, err: 0 };
    let timedOut = false;
    let capped = false;
    let aborted = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const kill = () => {
      if (child.pid !== undefined) killTree(child.pid);
    };
    const collect = (chunks: Buffer[], key: "out" | "err") => (data: Buffer) => {
      const room = cap - size[key];
      if (data.length > room && !capped) {
        capped = true;
        kill();
      }
      if (room <= 0) return;
      const part = data.length > room ? data.subarray(0, room) : data;
      chunks.push(part);
      size[key] += part.length;
    };
    const onAbort = () => {
      aborted = true;
      kill();
    };
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        timedOut,
        capped,
        aborted,
      });
    };

    child.stdout.on("data", collect(out, "out"));
    child.stderr.on("data", collect(err, "err"));
    child.stdout.on("error", () => {});
    child.stderr.on("error", () => {});
    child.stdin.on("error", () => {});
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.on("close", (code) => finish(code));

    if (opts.timeout !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, opts.timeout);
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}
