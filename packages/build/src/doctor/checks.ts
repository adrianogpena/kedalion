import { join } from "node:path";
import { INSTANCE_FILE, LOCK_FILE, LOCK_MAX_AGE_MS } from "@kedalion/core";
import { AUMID_KEY, SHORTCUT_FILE } from "../install/ports";
import type { Check, DoctorPorts, Line } from "./ports";

const WEBVIEW2_KEY = "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const IMPORT_ATTEMPTS_MAX = 2;

const ok = (name: string, text: string): Line => ({ status: "OK", name, text });
const warn = (name: string, text: string): Line => ({ status: "WARN", name, text });
const fail = (name: string, text: string): Line => ({ status: "FAIL", name, text });

/** `app_state` of the db as a map; undefined when there is no db or no table yet. */
export function readAppState(p: DoctorPorts): Record<string, string> | undefined {
  const file = join(p.home, "kedalion.db");
  if (!p.exists(file)) return undefined;
  let db;
  try {
    db = p.openReadOnly(file);
    const rows = db.all<{ key: string; value: string | null }>("select key, value from app_state");
    const out: Record<string, string> = {};
    for (const r of rows) out[String(r.key)] = r.value === null ? "" : String(r.value);
    return out;
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
}

function instancePid(p: DoctorPorts): number | undefined {
  const text = p.readText(join(p.home, INSTANCE_FILE));
  if (text === undefined) return undefined;
  try {
    const pid = (JSON.parse(text) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isInteger(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

export const bunCheck: Check = (p) => {
  const major = Number.parseInt(p.bunVersion.split(".")[0] ?? "", 10);
  return Number.isFinite(major) && major >= 1 ? ok("bun", p.bunVersion) : warn("bun", `${p.bunVersion} is older than expected`);
};

export const webviewCheck: Check = async (p) => {
  if (p.platform === "darwin") return ok("webview", "WKWebView is part of macOS");
  if (p.platform !== "win32") return warn("webview", "no webview runtime is checked on this platform");
  const version = await p.registryValue(WEBVIEW2_KEY, "pv");
  return version && version !== "0.0.0.0" ? ok("webview", `WebView2 ${version}`) : fail("webview", "WebView2 runtime not found; install it from Microsoft");
};

export const browserCheck: Check = (p) => {
  const path = p.browserPath();
  return path ? ok("browser", path) : warn("browser", "Edge or Chrome not found; the Browser view needs one");
};

function toolCheck(name: string, args: string[], missing: { status: "WARN" | "FAIL" | "OK"; text: string }): Check {
  return async (p) => {
    const out = await p.run(name, args);
    if (out !== null) return ok(name, out);
    return { status: missing.status, name, text: missing.text };
  };
}

export const gitCheck = toolCheck("git", ["--version"], { status: "FAIL", text: "not found; Git and Explorer need it" });
export const claudeCheck = toolCheck("claude", ["--version"], { status: "WARN", text: "not found; Agents cannot launch sessions" });
export const ghCheck = toolCheck("gh", ["--version"], { status: "OK", text: "not installed (optional)" });
export const kubectlCheck = toolCheck("kubectl", ["version", "--client"], { status: "WARN", text: "not found; the Kubernetes tools are unavailable" });

export const containerCheck: Check = async (p) => {
  const podman = await p.run("podman", ["--version"]);
  if (podman !== null) return ok("podman/docker", podman);
  const docker = await p.run("docker", ["--version"]);
  if (docker !== null) return ok("podman/docker", docker);
  return ok("podman/docker", "not installed (optional)");
};

export const workerCheck: Check = (p) => {
  const file = join(p.root, "packages", "agents", "src", "indexer", "worker.ts");
  return p.exists(file) ? ok("archive worker", "present") : fail("archive worker", `${file} is missing; run git pull and bun install`);
};

export const importCheck: Check = (p) => {
  const state = readAppState(p);
  if (!state) return ok("import", "no db yet, nothing pending");
  const pending = state["import.pending"];
  if (!pending || pending === "0") return ok("import", "nothing pending");
  const attempts = Number.parseInt(state["import.attempts"] ?? "0", 10) || 0;
  if (attempts >= IMPORT_ATTEMPTS_MAX) {
    return warn("import", `skipped after ${attempts} failed attempts; fix the cause and run bun run import again`);
  }
  return ok("import", `pending (attempt ${attempts} of ${IMPORT_ATTEMPTS_MAX}); runs at the next start`);
};

export const staleFilesCheck: Check = (p) => {
  const pid = instancePid(p);
  const problems: string[] = [];
  if (pid !== undefined && !p.processAlive(pid)) problems.push(`${INSTANCE_FILE} names pid ${pid}, which is not running`);
  const lockAge = p.mtimeMs(join(p.home, LOCK_FILE));
  if (lockAge !== undefined && p.now() - lockAge > LOCK_MAX_AGE_MS) problems.push(`${LOCK_FILE} is older than ${LOCK_MAX_AGE_MS / 1000} s`);
  return problems.length ? warn("stale files", `${problems.join("; ")}; the next start clears them`) : ok("stale files", "none");
};

export const crashCheck: Check = (p) => {
  const state = readAppState(p);
  if (!state || state["shutdown.clean"] === undefined) return ok("last crash", "no marker");
  const pid = instancePid(p);
  if (pid !== undefined && p.processAlive(pid)) return ok("last crash", "app is running");
  if (state["shutdown.clean"] === "true") return ok("last crash", "last run closed cleanly");
  const count = state["unclean_count"] ?? "0";
  return warn("last crash", `the last run ended unexpectedly (unclean count ${count})`);
};

export const toastCheck: Check = async (p) => {
  if (p.platform !== "win32") return ok("toasts", "no registration needed on this platform");
  const registered = await p.registryKeyExists(AUMID_KEY);
  const shortcut = p.exists(join(p.startMenuDir, SHORTCUT_FILE));
  if (registered && shortcut) return ok("toasts", "registered");
  return warn("toasts", "not registered; toasts need it, run bun run install-app");
};

export const CHECKS: Check[] = [
  bunCheck,
  webviewCheck,
  browserCheck,
  gitCheck,
  claudeCheck,
  ghCheck,
  kubectlCheck,
  containerCheck,
  workerCheck,
  importCheck,
  staleFilesCheck,
  crashCheck,
  toastCheck,
];
