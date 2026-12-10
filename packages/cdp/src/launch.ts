import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { AppError } from "@kedalion/contract";
import { findProcessesByCommandLine, killTree } from "@kedalion/platform/process";
import { run, spawn, type Child } from "@kedalion/proc";
import { pipeTransport, wsTransport, type Transport } from "./transport";

export type CdpChannel = "pipe" | "port";

/** Build constants (browser.md § Launch and lifetime); spike S1/S2 results flip them. */
export const CDP_CHANNEL: CdpChannel = "pipe";
export const DEVTOOLS_FRONTEND_PIPE = true;
export const TRACE_PIPE = true;

const DISK_CACHE_BYTES = 256 * 1024 * 1024;

export interface BrowserArgsOptions {
  profileDir: string;
  /** Default `CDP_CHANNEL`. */
  channel?: CdpChannel;
  /** Replaces the headless user agent, which bot checks (Cloudflare Turnstile) reject. */
  userAgent?: string;
  /** Hide the automation signals bot checks look for; default true. */
  hideAutomation?: boolean;
}

export function browserArgs(opts: BrowserArgsOptions): string[] {
  const channel = opts.channel ?? CDP_CHANNEL;
  const base = [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${opts.profileDir}`,
    `--disk-cache-size=${DISK_CACHE_BYTES}`,
    "--no-startup-window",
    "--disable-session-crashed-bubble",
    "--hide-crash-restore-bubble",
    channel === "pipe" ? "--remote-debugging-pipe" : "--remote-debugging-port=0",
  ];
  if (opts.hideAutomation === false) return base;
  return [
    ...base,
    // Bot checks treat navigator.webdriver = true and the 800x600 headless screen as automation.
    "--disable-blink-features=AutomationControlled",
    "--window-size=1920,1080",
    "--screen-info={1920x1080}",
    ...(opts.userAgent ? [`--user-agent=${opts.userAgent}`] : []),
  ];
}

/** Desktop user agent of a regular (not headless) browser of the given major version, in Chrome's reduced format. */
export function desktopUserAgent(major: number, edge: boolean, platform: NodeJS.Platform = process.platform): string {
  const os = platform === "win32" ? "Windows NT 10.0; Win64; x64" : platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "X11; Linux x86_64";
  const v = `${major}.0.0.0`;
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36${edge ? ` Edg/${v}` : ""}`;
}

/** Major version of an Edge/Chrome install, from the version-named folder next to the executable (Windows layout). */
export function browserMajorVersion(executable: string): number | undefined {
  try {
    const majors = readdirSync(dirname(executable))
      .map((name) => /^(\d+)\.\d+\.\d+\.\d+$/.exec(name)?.[1])
      .filter((m): m is string => !!m)
      .map(Number);
    return majors.length ? Math.max(...majors) : undefined;
  } catch {
    return undefined;
  }
}

/** Major version from the version folder, else from `<exe> --version`. */
async function browserMajor(executable: string): Promise<number | undefined> {
  const folder = browserMajorVersion(executable);
  if (folder) return folder;
  try {
    const r = await run(executable, ["--version"], { timeout: 5000 });
    const m = /(\d+)\.\d+\.\d+\.\d+/.exec(r.stdout);
    return m ? Number(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

export function parsePortFile(text: string): { port: number; wsPath: string } | null {
  const lines = text.split(/\r?\n/);
  const port = Number(lines[0]?.trim());
  const wsPath = lines[1]?.trim() ?? "";
  if (!Number.isInteger(port) || port <= 0 || !wsPath) return null;
  return { port, wsPath };
}

export interface LaunchOptions extends BrowserArgsOptions {
  /** The executable to start; choosing it is the caller's job. */
  executable: string;
  /** Port mode: how long to wait for the port file; default 15,000 ms. */
  timeoutMs?: number;
  /** Pipe mode: how long the pipe may stay silent before the port fallback; default 5,000 ms. */
  pipeOpenMs?: number;
  /** How long no process with the profile on its command line means the launch failed; default 2,000 ms. */
  processWaitMs?: number;
  /** Pipe mode: fall back to port mode when the launcher exits and the pipe never opens; default true. */
  allowPortFallback?: boolean;
}

export interface BrowserCapabilities {
  channel: CdpChannel;
  devtoolsFrontend: boolean;
  trace: boolean;
}

export interface LaunchedBrowser {
  channel: CdpChannel;
  capabilities: BrowserCapabilities;
  transport: Transport;
  /** Port mode only: `http://127.0.0.1:<port>`. */
  httpBase?: string;
  /** Resolves when the browser is gone (the pipe or the monitor connection closed). */
  exited: Promise<void>;
  /** Closes the browser; takes at most 2 s. */
  stop(): Promise<void>;
  child: Child;
}

const unavailable = (text: string) => new AppError("internal", "browser_unavailable", text);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const CLOSE_CMD = JSON.stringify({ id: 2147483646, method: "Browser.close" });
const PROBE_ID = 2147483645;

function closedPromise(transport: Transport): Promise<void> {
  return new Promise<void>((resolve) => transport.onClose(resolve));
}

function makeStop(transport: Transport, child: Child, exited: Promise<void>): () => Promise<void> {
  return async () => {
    try {
      transport.send(CLOSE_CMD);
    } catch {
      // already gone
    }
    await Promise.race([exited, sleep(1400)]);
    await Promise.race([child.kill(), sleep(500)]);
    transport.close();
  };
}

async function waitForProcesses(profileDir: string, ms: number): Promise<boolean> {
  const needle = `--user-data-dir=${profileDir}`;
  const deadline = Date.now() + ms;
  do {
    if (findProcessesByCommandLine(needle).length > 0) return true;
    await sleep(100);
  } while (Date.now() < deadline);
  return false;
}

function killProfileProcesses(profileDir: string): void {
  for (const p of findProcessesByCommandLine(`--user-data-dir=${profileDir}`)) killTree(p.pid);
}

/** Pipe attempt; null means the launcher exited without opening the pipe and a port start should follow. */
async function launchPipe(executable: string, args: string[], opts: LaunchOptions): Promise<LaunchedBrowser | null> {
  const child = spawn(executable, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], processGroup: true });
  if (child.error || child.pid === undefined) throw unavailable(`Could not start the browser: ${child.error?.message ?? executable}`);
  const transport = pipeTransport(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const exited = closedPromise(transport);
  let exitedChild = false;
  child.onExit(() => {
    exitedChild = true;
  });

  const opened = new Promise<boolean>((resolve) => {
    transport.onMessage((text) => {
      try {
        if (JSON.parse(text).id === PROBE_ID) resolve(true);
      } catch {
        // not a reply
      }
    });
    void exited.then(() => resolve(false));
  });
  transport.send(JSON.stringify({ id: PROBE_ID, method: "Browser.getVersion" }));
  const ok = await Promise.race([opened, sleep(opts.pipeOpenMs ?? 5000).then(() => false)]);
  if (ok) {
    return {
      channel: "pipe",
      capabilities: { channel: "pipe", devtoolsFrontend: DEVTOOLS_FRONTEND_PIPE, trace: TRACE_PIPE },
      transport,
      exited,
      stop: makeStop(transport, child, exited),
      child,
    };
  }

  transport.close();
  if (!exitedChild) {
    await child.kill();
    throw unavailable("The browser did not open the debugging pipe");
  }
  if (!(await waitForProcesses(opts.profileDir, opts.processWaitMs ?? 2000))) throw unavailable("The browser exited right after it started");
  if (opts.allowPortFallback === false) {
    killProfileProcesses(opts.profileDir);
    throw unavailable("The browser channel is not available on this machine");
  }
  killProfileProcesses(opts.profileDir);
  await sleep(300);
  return null;
}

async function launchPort(executable: string, args: string[], opts: LaunchOptions): Promise<LaunchedBrowser> {
  const portFile = join(opts.profileDir, "DevToolsActivePort");
  rmSync(portFile, { force: true });
  const child = spawn(executable, args, { stdio: ["ignore", "ignore", "ignore"], processGroup: true });
  if (child.error || child.pid === undefined) throw unavailable(`Could not start the browser: ${child.error?.message ?? executable}`);
  let exitedChild = false;
  child.onExit(() => {
    exitedChild = true;
  });
  const deadline = Date.now() + (opts.timeoutMs ?? 15000);
  const needle = `--user-data-dir=${opts.profileDir}`;
  const processWait = opts.processWaitMs ?? 2000;
  let noProcessSince: number | undefined;
  let lastCheck = 0;
  while (Date.now() < deadline) {
    if (existsSync(portFile)) {
      const parsed = parsePortFile(readFileSync(portFile, "utf8"));
      if (parsed) {
        try {
          const transport = await wsTransport(`ws://127.0.0.1:${parsed.port}${parsed.wsPath}`);
          const exited = closedPromise(transport);
          return {
            channel: "port",
            capabilities: { channel: "port", devtoolsFrontend: true, trace: true },
            transport,
            httpBase: `http://127.0.0.1:${parsed.port}`,
            exited,
            stop: makeStop(transport, child, exited),
            child,
          };
        } catch {
          // the port file may be stale for a moment; keep polling
        }
      }
    }
    if (exitedChild && Date.now() - lastCheck >= 250) {
      lastCheck = Date.now();
      if (findProcessesByCommandLine(needle).length > 0) noProcessSince = undefined;
      else {
        noProcessSince ??= Date.now();
        if (Date.now() - noProcessSince >= processWait) throw unavailable("The browser exited right after it started");
      }
    }
    await sleep(50);
  }
  await child.kill();
  throw unavailable("The browser did not report a debugging port; a stale browser process may hold the profile");
}

export async function launchBrowser(opts: LaunchOptions): Promise<LaunchedBrowser> {
  const channel = opts.channel ?? CDP_CHANNEL;
  const major = opts.userAgent || opts.hideAutomation === false ? undefined : await browserMajor(opts.executable);
  const userAgent = opts.userAgent ?? (major ? desktopUserAgent(major, /msedge/i.test(basename(opts.executable))) : undefined);
  const args = (ch: CdpChannel) => browserArgs({ ...opts, channel: ch, ...(userAgent ? { userAgent } : {}) });
  if (channel === "pipe") {
    const launched = await launchPipe(opts.executable, args("pipe"), opts);
    if (launched) return launched;
  }
  return launchPort(opts.executable, args("port"), opts);
}
