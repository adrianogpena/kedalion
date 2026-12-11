import { execFile } from "node:child_process";

export type RegRunner = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export const runReg: RegRunner = (args) =>
  new Promise((resolve) => {
    execFile("reg.exe", args, { windowsHide: true, timeout: 10_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

const MISSING = /unable to find|cannot find|was unable/i;

/** The REG_SZ / REG_EXPAND_SZ data in `reg query` output; `name` null reads the default value. */
export function parseRegValue(stdout: string, name: string | null): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s+(.+?)\s+(REG_SZ|REG_EXPAND_SZ)(?:\s+(.*?))?\s*$/.exec(line);
    if (!m) continue;
    const label = m[1] ?? "";
    if (name === null ? label.startsWith("(") || label === "<NO NAME>" : label.toLowerCase() === name.toLowerCase()) {
      return m[3] ?? "";
    }
  }
  return null;
}

/** A string value, or null when the key or the value is absent. `name` null = the default value. */
export async function getValue(key: string, name: string | null, run: RegRunner = runReg): Promise<string | null> {
  const r = await run(name === null ? ["query", key, "/ve"] : ["query", key, "/v", name]);
  return r.code === 0 ? parseRegValue(r.stdout, name) : null;
}

export async function keyExists(key: string, run: RegRunner = runReg): Promise<boolean> {
  return (await run(["query", key])).code === 0;
}

export async function setValue(key: string, name: string | null, data: string, run: RegRunner = runReg): Promise<void> {
  const r = await run(name === null ? ["add", key, "/ve", "/d", data, "/f"] : ["add", key, "/v", name, "/d", data, "/f"]);
  if (r.code !== 0) throw new Error(`reg.exe failed: ${r.stderr.trim()}`);
}

/** Absent values are fine. */
export async function deleteValue(key: string, name: string, run: RegRunner = runReg): Promise<void> {
  const r = await run(["delete", key, "/v", name, "/f"]);
  if (r.code !== 0 && !MISSING.test(r.stderr)) throw new Error(`reg.exe failed: ${r.stderr.trim()}`);
}

/** Absent keys are fine. */
export async function deleteKey(key: string, run: RegRunner = runReg): Promise<void> {
  const r = await run(["delete", key, "/f"]);
  if (r.code !== 0 && !MISSING.test(r.stderr)) throw new Error(`reg.exe failed: ${r.stderr.trim()}`);
}
