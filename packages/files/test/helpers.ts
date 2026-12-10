import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRootTable, createRootedFs, type RootedFs } from "../src/service";

export interface Fixture {
  dir: string;
  root: string;
  fs: RootedFs;
  file(rel: string, content?: string | Uint8Array): string;
  cleanup(): void;
}

export function fixture(): Fixture {
  const base = mkdtempSync(join(tmpdir(), "kd-files-"));
  const dir = join(base, "root");
  mkdirSync(dir);
  const roots = createRootTable();
  const root = roots.register(dir);
  const fs = createRootedFs({ roots, platform: { isHidden: () => false } });
  return {
    dir,
    root,
    fs,
    file(rel, content = "") {
      const p = join(dir, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
      return p;
    },
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

export const outsideDir = (f: Fixture) => {
  const out = join(dirname(f.dir), "outside");
  mkdirSync(out, { recursive: true });
  return out;
};

export async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
  return "none";
}
