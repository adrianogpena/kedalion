import type { Db } from "@kedalion/core";

export type Status = "OK" | "WARN" | "FAIL";

export interface Line {
  status: Status;
  name: string;
  text: string;
}

/** Everything the checks touch; the real ones are in `real.ts`, tests pass fakes. All of it is read-only. */
export interface DoctorPorts {
  platform: NodeJS.Platform;
  home: string;
  /** Repo root (the folder with `packages/`). */
  root: string;
  bunVersion: string;
  now(): number;
  /** First line of the output of `<cmd> <args>`, or null when it is missing or fails. */
  run(cmd: string, args: string[]): Promise<string | null>;
  exists(path: string): boolean;
  readText(path: string): string | undefined;
  mtimeMs(path: string): number | undefined;
  processAlive(pid: number): boolean;
  openReadOnly(file: string): Db;
  registryValue(key: string, name: string | null): Promise<string | null>;
  registryKeyExists(key: string): Promise<boolean>;
  /** Path of Edge or Chrome, or null. */
  browserPath(): string | null;
  startMenuDir: string;
}

export type Check = (p: DoctorPorts) => Promise<Line> | Line;
