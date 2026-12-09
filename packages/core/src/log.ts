import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRedactor, type Redactor } from "./redact";

export type Level = "error" | "warn" | "info" | "debug";
const RANK: Record<Level, number> = { error: 0, warn: 1, info: 2, debug: 3 };

export const LOG_FILE = "kedalion.log";
export const MAX_FILES = 5;
export const MAX_BYTES = 2 * 1024 * 1024;

export interface ModuleLog {
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
  debug(message: string): void;
}

export interface LogOptions {
  dir: string;
  level: Level;
  foreground?: boolean;
  redactor?: Redactor;
  maxBytes?: number;
  maxFiles?: number;
  now?: () => Date;
  console?: (line: string) => void;
}

export interface Log {
  (module: string): ModuleLog;
  setLevel(level: Level): void;
  file: string;
  redactor: Redactor;
}

export function createLog(opts: LogOptions): Log {
  const logsDir = join(opts.dir, "logs");
  const file = join(logsDir, LOG_FILE);
  const redactor = opts.redactor ?? createRedactor();
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  const maxFiles = opts.maxFiles ?? MAX_FILES;
  const now = opts.now ?? (() => new Date());
  const toConsole = opts.console ?? ((line: string) => console.error(line));
  let level = opts.level;
  mkdirSync(logsDir, { recursive: true });

  const rotate = (): void => {
    rmSync(`${file}.${maxFiles - 1}`, { force: true });
    for (let i = maxFiles - 2; i >= 1; i--) {
      if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    }
    if (existsSync(file)) renameSync(file, `${file}.1`);
  };

  const write = (lvl: Level, module: string, message: string): void => {
    if (RANK[lvl] > RANK[level]) return;
    const line = `${now().toISOString()} ${lvl.toUpperCase()} ${module} ${redactor.redact(message).replace(/\r?\n/g, "\\n")}\n`;
    try {
      const size = existsSync(file) ? statSync(file).size : 0;
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
      appendFileSync(file, line);
    } catch {}
    if (opts.foreground) toConsole(line.trimEnd());
  };

  const log = ((module: string): ModuleLog => ({
    error: (m) => write("error", module, m),
    warn: (m) => write("warn", module, m),
    info: (m) => write("info", module, m),
    debug: (m) => write("debug", module, m),
  })) as Log;
  log.setLevel = (l) => {
    level = l;
  };
  log.file = file;
  log.redactor = redactor;
  return log;
}

export function installCrashLogging(
  log: Log,
  proc: Pick<NodeJS.Process, "on"> = process,
): void {
  const text = (e: unknown): string => (e instanceof Error ? (e.stack ?? e.message) : String(e));
  const l = log("crash");
  proc.on("uncaughtException", (e) => l.error(`uncaught exception: ${text(e)}`));
  proc.on("unhandledRejection", (e) => l.error(`unhandled rejection: ${text(e)}`));
}
