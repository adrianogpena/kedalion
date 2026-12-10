import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestModuleContext, type TestModuleContext } from "@kedalion/core/testing";
import type { ToolCtx } from "@kedalion/mcp/context";
import { findCdpBrowser } from "@kedalion/platform/browser-launch";
import { browserMigrations } from "../src/ext/g1";
import { browserModule } from "../src/module";

const enabled = process.env.KEDALION_REAL_BROWSER === "1";
const found = enabled ? findCdpBrowser(undefined) : null;
const real = enabled && !!found ? describe : describe.skip;

const PAGE = `<!doctype html><title>Smoke page</title><h1>Smoke heading</h1>
<button id="go" onclick="document.getElementById('out').textContent='Clicked it'">Press me</button><div id="out"></div>`;

let home = "";
let server: Server | undefined;
let base = "";
let mctx: TestModuleContext | undefined;

const ctx = (): ToolCtx =>
  ({ caller: { launchId: "L1", projectId: null }, mctx, callId: "c1", signal: new AbortController().signal, log: {} }) as unknown as ToolCtx;

async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const t = browserModule.tools.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  const out = await t.handler(ctx(), t.input.parse(args));
  if (typeof out === "string") return out;
  const o = out as { text?: string; content?: { type: string; text?: string }[] };
  return o.text ?? (o.content ?? []).map((c) => c.text ?? `[${c.type}]`).join("\n");
}

beforeAll(async () => {
  if (!enabled || !found) return;
  home = mkdtempSync(join(tmpdir(), "kedalion-g17-"));
  server = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(PAGE);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  mctx = createTestModuleContext({ home, modules: [browserModule] });
  (mctx.ctx as { approvals: unknown }).approvals = { isApproved: () => true };
  for (const m of browserMigrations()) m.up(mctx.db);
  mctx.db.exec("create table if not exists runtime_state(key text primary key, value text, updated_at integer)");
  await browserModule.start!(mctx);
});

afterAll(async () => {
  await browserModule.onQuit?.();
  server?.close();
  mctx?.dispose();
  if (home) rmSync(home, { recursive: true, force: true });
});

real("real browser through the module", () => {
  test("opens a local page, snapshots its button, clicks it, lists and closes the tab", async () => {
    const opened = await call("browser_open", { url: base });
    expect(opened).toContain("127.0.0.1");

    const snap = await call("browser_snapshot");
    expect(snap).toContain("Smoke page");
    expect(snap).toContain("Press me");

    const clicked = await call("browser_click", { text: "Press me" });
    expect(clicked).toContain("Clicked it");

    const tabs = await call("browser_tabs");
    expect(tabs).toContain("t1");
    expect(tabs).toContain(base);

    const closed = await call("browser_close", {});
    expect(closed.length).toBeGreaterThan(0);
    expect(await call("browser_tabs")).toBe("No tabs are open.");
  }, 90_000);
});
