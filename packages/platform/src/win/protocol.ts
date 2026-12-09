import { execFile } from "node:child_process";

export type RegRunner = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

const runReg: RegRunner = (args) =>
  new Promise((resolve) => {
    execFile("reg.exe", args, { windowsHide: true, timeout: 10_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

export interface WindowsProtocolOptions {
  /** URL scheme, e.g. `kedalion`. */
  scheme: string;
  /** Display name: Windows shows `URL:<name>`. */
  name: string;
  /** The full open command, with `%1` for the URI. */
  command: string;
  /** Icon file, shown as `"<icon>",0`. */
  icon?: string;
  run?: RegRunner;
}

const keyOf = (scheme: string) => `HKCU\\Software\\Classes\\${scheme}`;

/** `"<System32>\conhost.exe" --headless "<bun>" "<entry>" --open-url "%1"`: no console window, the URI is one argv. */
export function headlessOpenCommand(conhost: string, bun: string, entry: string): string {
  return `"${conhost}" --headless "${bun}" "${entry}" --open-url "%1"`;
}

/** One `reg.exe add` per value the protocol needs. */
export function protocolArgv(opts: Omit<WindowsProtocolOptions, "run">): string[][] {
  const key = keyOf(opts.scheme);
  const adds = [
    ["add", key, "/ve", "/d", `URL:${opts.name}`, "/f"],
    ["add", key, "/v", "URL Protocol", "/d", "", "/f"],
  ];
  if (opts.icon) adds.push(["add", `${key}\\DefaultIcon`, "/ve", "/d", `"${opts.icon}",0`, "/f"]);
  adds.push(["add", `${key}\\shell\\open\\command`, "/ve", "/d", opts.command, "/f"]);
  return adds;
}

/** The data of the first REG_SZ value in `reg query` output (the default value's name is localized). */
export function parseFirstRegSz(stdout: string): string | null {
  const m = stdout.match(/^\s*\S.*?\s+REG_SZ\s+(.+?)\s*$/m);
  return m?.[1] ?? null;
}

export async function registerWindowsProtocol(opts: WindowsProtocolOptions): Promise<void> {
  const run = opts.run ?? runReg;
  for (const args of protocolArgv(opts)) {
    const r = await run(args);
    if (r.code !== 0) throw new Error(`reg.exe failed: ${r.stderr.trim()}`);
  }
}

export async function unregisterWindowsProtocol(scheme: string, run: RegRunner = runReg): Promise<void> {
  const r = await run(["delete", keyOf(scheme), "/f"]);
  // 1 = the key does not exist.
  if (r.code !== 0 && !/unable to find/i.test(r.stderr)) throw new Error(`reg.exe failed: ${r.stderr.trim()}`);
}

/** The registered open command, or null when absent. */
export async function registeredWindowsCommand(scheme: string, run: RegRunner = runReg): Promise<string | null> {
  const r = await run(["query", `${keyOf(scheme)}\\shell\\open\\command`, "/ve"]);
  return r.code === 0 ? parseFirstRegSz(r.stdout) : null;
}
