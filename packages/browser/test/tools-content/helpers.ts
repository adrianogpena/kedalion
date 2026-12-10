import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { browserMigrations, createBrowserStores } from "../../src/ext/g1";
import { createContentTools } from "../../src/ext/g11";
import type { PageToolDeps } from "../../src/types";
import { ctxOf, deps, fakeService as baseService, fakeSession, rec, type FakeOpts } from "../tools-page/fake";

export { ctxOf, deps, fakeSession, rec };

export const WARNING = "Warning: this affects the whole browser profile (another session has open tabs).";

/** The page-tools fake plus `profileWarning` (not part of that fake). */
export function fakeService(o: FakeOpts = {}, warning = "") {
  const f = baseService(o);
  (f.svc as unknown as { profileWarning: (caller: string | null) => string }).profileWarning = () => warning;
  return f;
}

export const tmp = (): string => mkdtempSync(join(tmpdir(), "kd-content-"));

export function stores() {
  const db = openDb(":memory:");
  for (const m of browserMigrations()) m.up(db);
  return createBrowserStores(db);
}

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
export const WEBP = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]);

/** The body passed to callKd (the page library source also contains every kd.* name). */
export const bodyOf = (expression: unknown): string => {
  const e = String(expression);
  const i = e.lastIndexOf("const v = await (");
  return i < 0 ? e : e.slice(i);
};

export const evalValue = (v: unknown) => ({ result: { type: "object", value: JSON.stringify(v) } });

export interface FakeSite {
  [url: string]: { title?: string; markdown?: string; links?: string[]; images?: string[]; status?: number; challenge?: string | null };
}

/** Serves resources through Network.loadNetworkResource: url -> {bytes, type, status}. */
export type Resources = Record<string, { bytes: Buffer; type?: string; status?: number } | undefined>;

export function resourceReplies(resources: Resources, state: { streams: Map<string, Buffer> }) {
  return (method: string, p: any): unknown | undefined => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
    if (method === "Network.loadNetworkResource") {
      const r = resources[p.url];
      if (!r) return { resource: { success: false, netErrorName: "net::ERR_FAILED" } };
      state.streams.set(`s:${p.url}`, r.bytes);
      return { resource: { success: true, stream: `s:${p.url}`, httpStatusCode: r.status ?? 200, headers: r.type ? { "Content-Type": r.type } : {} } };
    }
    if (method === "IO.read") {
      const b = state.streams.get(p.handle);
      state.streams.delete(p.handle);
      return { data: (b ?? Buffer.alloc(0)).toString("base64"), base64Encoded: true, eof: true };
    }
    if (method === "IO.close") return {};
    return undefined;
  };
}

export function runTool(name: string, args: Record<string, unknown>, d: PageToolDeps = deps(), caller: string | null = "L1"): Promise<any> {
  const tool = createContentTools(stores(), d).find((t) => t.name === name)!;
  return tool.handler(ctxOf(caller), args) as Promise<any>;
}

export function runWith(s: ReturnType<typeof stores>, name: string, args: Record<string, unknown>, d: PageToolDeps = deps(), caller: string | null = "L1"): Promise<any> {
  const tool = createContentTools(s, d).find((t) => t.name === name)!;
  return tool.handler(ctxOf(caller), args) as Promise<any>;
}
