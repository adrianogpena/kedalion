import { linkSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import { randomHex, safeEqual } from "./auth";
import { HAND_OFF_PATH, jsonResponse, readJsonBody, errorResponse, type UnauthHandler } from "./http";
import { parseLink, type Link } from "./link";
import type { InstanceLock } from "./boot";
import type { PlatformPort } from "./ports";

/*
 * Single instance (terminal.md "Start, single instance, links"), quoted:
 * - `~/.kedalion/instance.json` = `{pid, port, secret, ...}`, mode 0600, written once the server
 *   listens, removed at exit only if its pid is ours. `secret` = 48 hex chars (24 random bytes).
 * - Launch order: read `instance.json`; if valid, `POST http://127.0.0.1:<port>/api/instance/open`
 *   with header `x-kedalion-instance: <secret>` and JSON `{uri?}`, timeout 3 s. `{ok:true}` means
 *   handed off: print "<name> is already running; focused the window." and exit 0. Non-ok, timeout
 *   or no file means stale: continue.
 * - Start-up lock `instance.lock` (content = pid; created by linking a complete temp file). Held by
 *   another live launch: poll the hand-off every 250 ms for 10 s, then "Another <name> launch is
 *   starting but doesn't answer. Try again." and exit 1. A lock is stale when its pid is not alive
 *   (EPERM counts alive), or the pid is ours, or it was last touched more than 60 s ago and its pid
 *   is not the one in `instance.json`. The holder touches the lock every 10 s until it has written
 *   `instance.json`. After linking, wait 100 ms and re-read: if another launch removed ours, give
 *   up as held. The lock is removed at exit if it is ours.
 * - `--restore-wait <pid>` skips the hand-off, polls `processAlive(pid)` every 250 ms for up to
 *   10 s, then takes the lock. Alive after 10 s: exit 1. `--dev` has no single instance (but
 *   `--restore-wait` still applies). `--smoke` takes the lock but never hands off.
 */

export const INSTANCE_HEADER = "x-kedalion-instance";
export const INSTANCE_FILE = "instance.json";
export const LOCK_FILE = "instance.lock";
export const LOCK_MAX_AGE_MS = 60_000;
export const LOCK_TOUCH_MS = 10_000;

export interface InstanceInfo {
  pid: number;
  port: number;
  secret: string;
}

const isInfo = (v: unknown): v is InstanceInfo => {
  if (v === null || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    Number.isInteger(o.pid) &&
    Number.isInteger(o.port) &&
    (o.port as number) > 0 &&
    (o.port as number) < 65536 &&
    typeof o.secret === "string" &&
    o.secret.length > 0
  );
};

export interface InstanceOptions {
  home: string;
  name?: string;
  platform: Pick<PlatformPort, "json" | "processAlive" | "fileperms">;
  flags?: { dev?: boolean; smoke?: boolean; restoreWait?: number };
  /** A link from `--open-url`, forwarded to the running instance. */
  uri?: string;
  pid?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  print?: (message: string) => void;
  onExit?: (fn: () => void) => void;
  pollMs?: number;
  waitMs?: number;
  handOffTimeoutMs?: number;
}

export interface Instance extends InstanceLock {
  /** In memory per process; 48 hex chars. */
  readonly secret: string;
  /** What the process should exit with after a failed `acquire`; set by `handOff`. */
  exitCode: number;
  tryHandOff(): Promise<boolean>;
  /** Writes instance.json once the server listens and stops touching the lock. */
  publish(port: number): void;
}

export const INSTANCE_MSG = {
  running: (name: string) => `${name} is already running; focused the window.`,
  notAnswering: (name: string) => `Another ${name} launch is starting but doesn't answer. Try again.`,
  restoreBusy: (name: string) => `The previous ${name} is still closing. Try again.`,
} as const;

export function createInstance(opts: InstanceOptions): Instance {
  const name = opts.name ?? "Kedalion";
  const pid = opts.pid ?? process.pid;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const doFetch = opts.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const print = opts.print ?? ((m: string) => console.log(m));
  const onExit = opts.onExit ?? ((fn: () => void) => void process.on("exit", fn));
  const pollMs = opts.pollMs ?? 250;
  const waitMs = opts.waitMs ?? 10_000;
  const flags = opts.flags ?? {};
  const secret = randomHex(24);
  const infoFile = join(opts.home, INSTANCE_FILE);
  const lockFile = join(opts.home, LOCK_FILE);

  let enabled = false;
  let handedOff = false;
  let restoreBusy = false;
  let lockHeld = false;
  let exitHooked = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const readInfo = () => opts.platform.json.read<InstanceInfo>(infoFile, isInfo);
  const lockPid = (): number | null => {
    try {
      const n = Number(readFileSync(lockFile, "utf8").trim());
      return Number.isInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  };

  const stale = (holder: number | null): boolean => {
    if (holder === null || holder === pid || !opts.platform.processAlive(holder)) return true;
    let mtime: number;
    try {
      mtime = statSync(lockFile).mtimeMs;
    } catch {
      return true;
    }
    return now() - mtime > LOCK_MAX_AGE_MS && readInfo()?.pid !== holder;
  };

  async function takeLock(): Promise<boolean> {
    mkdirSync(opts.home, { recursive: true });
    const tmp = `${lockFile}.${pid}.tmp`;
    writeFileSync(tmp, String(pid));
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          linkSync(tmp, lockFile);
        } catch (err) {
          if ((err as { code?: string }).code !== "EEXIST") throw err;
          if (!stale(lockPid())) return false;
          rmSync(lockFile, { force: true });
          continue;
        }
        await sleep(100);
        return lockPid() === pid;
      }
      return false;
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  async function tryHandOff(): Promise<boolean> {
    const info = readInfo();
    if (!info) return false;
    try {
      const res = await doFetch(`http://127.0.0.1:${info.port}${HAND_OFF_PATH}`, {
        method: "POST",
        headers: { [INSTANCE_HEADER]: info.secret, "content-type": "application/json" },
        body: JSON.stringify(opts.uri ? { uri: opts.uri } : {}),
        signal: AbortSignal.timeout(opts.handOffTimeoutMs ?? 3000),
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { ok?: unknown };
      return body.ok === true;
    } catch {
      return false;
    }
  }

  function release(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
    if (!enabled) return;
    if (readInfo()?.pid === pid) rmSync(infoFile, { force: true });
    if (lockHeld && lockPid() === pid) rmSync(lockFile, { force: true });
    lockHeld = false;
  }

  const self: Instance = {
    secret,
    exitCode: 0,
    tryHandOff,
    async acquire() {
      const waiting = flags.restoreWait;
      if (flags.dev && waiting === undefined) return true;
      if (waiting !== undefined) {
        for (let waited = 0; opts.platform.processAlive(waiting); waited += pollMs) {
          if (waited >= waitMs) {
            restoreBusy = true;
            return false;
          }
          await sleep(pollMs);
        }
      } else if (!flags.smoke && (await tryHandOff())) {
        handedOff = true;
        return false;
      }
      if (!(await takeLock())) return false;
      enabled = true;
      lockHeld = true;
      timer = setInterval(() => {
        try {
          const t = new Date(now());
          utimesSync(lockFile, t, t);
        } catch {}
      }, LOCK_TOUCH_MS);
      (timer as { unref?: () => void }).unref?.();
      if (!exitHooked) {
        exitHooked = true;
        onExit(release);
      }
      return true;
    },
    async handOff() {
      if (restoreBusy) {
        print(INSTANCE_MSG.restoreBusy(name));
        self.exitCode = 1;
        return;
      }
      if (!handedOff) {
        for (let waited = 0; waited < waitMs; waited += pollMs) {
          if (await tryHandOff()) {
            handedOff = true;
            break;
          }
          await sleep(pollMs);
        }
      }
      if (handedOff) {
        print(INSTANCE_MSG.running(name));
        self.exitCode = 0;
      } else {
        print(INSTANCE_MSG.notAnswering(name));
        self.exitCode = 1;
      }
    },
    publish(port) {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (!enabled) return;
      opts.platform.json.write(infoFile, { pid, port, secret }, { mode: 0o600 });
      opts.platform.fileperms.restrict(infoFile);
    },
    release,
  };
  return self;
}

/**
 * The unauthenticated `POST /api/instance/open` handler: header secret (constant-time compare,
 * 403 `Forbidden` otherwise), body `{uri?}` parsed by the one link parser. The reply carries no
 * session token.
 */
export function handOffHandler(
  secret: string,
  onOpen: (link: Link | undefined) => void | Promise<void>,
  log?: (message: string) => void,
): UnauthHandler {
  return async (req) => {
    const given = req.headers.get(INSTANCE_HEADER);
    if (req.method !== "POST" || given === null || !safeEqual(given, secret)) {
      return errorResponse(new AppError("forbidden", "Forbidden", "Forbidden"));
    }
    try {
      const body = await readJsonBody(req);
      const link = typeof body.uri === "string" ? parseLink(body.uri, log) : undefined;
      await onOpen(link);
      return jsonResponse({ ok: true });
    } catch (e) {
      if (e instanceof AppError) return errorResponse(e);
      throw e;
    }
  };
}
