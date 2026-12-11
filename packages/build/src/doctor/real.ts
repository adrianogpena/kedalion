import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { processAlive } from "@kedalion/platform/process";
import { openReadOnly } from "@kedalion/platform/sqlite";
import { getValue, keyExists } from "@kedalion/platform/win/registry";
import { dataHome, startMenuDir } from "../install/env";
import type { DoctorPorts } from "./ports";

function runFirstLine(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (v: string | null) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    try {
      const child = spawn(cmd, args, { shell: process.platform === "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => {
        child.kill();
        finish(null);
      }, 8000);
      child.stdout.on("data", (d) => (out += String(d)));
      child.stderr.on("data", (d) => (out += String(d)));
      child.on("error", () => finish(null));
      child.on("close", (code) => {
        clearTimeout(timer);
        finish(code === 0 ? (out.split(/\r?\n/).find((l) => l.trim()) ?? "").trim() || "found" : null);
      });
    } catch {
      finish(null);
    }
  });
}

function findBrowser(platform: NodeJS.Platform, env: Record<string, string | undefined>): string | null {
  const rels = ["Microsoft\\Edge\\Application\\msedge.exe", "Google\\Chrome\\Application\\chrome.exe"];
  const candidates: string[] = [];
  if (platform === "win32") {
    for (const rel of rels) for (const root of ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"]) if (env[root]) candidates.push(join(env[root] as string, rel));
  } else if (platform === "darwin") {
    candidates.push("/Applications/Microsoft Edge.app", "/Applications/Google Chrome.app");
  }
  return candidates.find((c) => existsSync(c)) ?? null;
}

export function realPorts(root: string, env: Record<string, string | undefined> = process.env): DoctorPorts {
  return {
    platform: process.platform,
    home: dataHome(env),
    root,
    bunVersion: Bun.version,
    now: () => Date.now(),
    run: runFirstLine,
    exists: (path) => existsSync(path),
    readText(path) {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    mtimeMs(path) {
      try {
        return statSync(path).mtimeMs;
      } catch {
        return undefined;
      }
    },
    processAlive,
    openReadOnly,
    registryValue: (key, name) => (process.platform === "win32" ? getValue(key, name) : Promise.resolve(null)),
    registryKeyExists: (key) => (process.platform === "win32" ? keyExists(key) : Promise.resolve(false)),
    browserPath: () => findBrowser(process.platform, env),
    startMenuDir: startMenuDir(env),
  };
}
