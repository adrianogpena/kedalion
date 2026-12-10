import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { createStoreModule, migrate, openStoreDb } from "../src";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kd-module-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("store module", () => {
  test("backup routes", async () => {
    const db = openStoreDb(join(home, "kedalion.db"));
    migrate(db, [{ owner: "core", up: (d) => d.exec("create table app_state (key text primary key, value text)") }], { beforePending: () => {} });
    let opened = "";
    let staged = 0;
    const mod = createStoreModule({
      home,
      db: () => db,
      knownVersion: 1,
      vaultEntries: () => [{ ref: "a", value: "b" }, { ref: "c", value: undefined }],
      openFolder: (p) => void (opened = p),
      onRestoreStaged: () => void staged++,
    });
    const call = (id: string, input: unknown = {}) => (mod.routes.find((r: RouteImpl) => r.def.id === id) as RouteImpl).handler(input, {} as never);
    expect(mod.routes.map((r) => r.def.id)).toEqual(["backup.list", "backup.now", "backup.restore", "backup.exportVault", "backup.openFolder"]);
    expect(await call("backup.list")).toEqual([]);
    const { id } = (await call("backup.now")) as { id: string };
    expect(((await call("backup.list")) as { id: string }[])[0]?.id).toBe(id);
    const ex = (await call("backup.exportVault", { passphrase: "pw" })) as { id: string; unreadable: number };
    expect(ex.unreadable).toBe(1);
    expect(await call("backup.restore", { id })).toEqual({ ok: true });
    expect(staged).toBe(1);
    expect(existsSync(join(home, "restore.pending", "kedalion.db"))).toBe(true);
    expect(() => call("backup.restore", {})).toThrow(AppError);
    await call("backup.openFolder");
    expect(opened).toBe(join(home, "backups"));
    db.close();
  });
});

describe("static store module", () => {
  test("start fills the deps and routes answer", async () => {
    const { createTestModuleContext } = await import("@kedalion/core/testing");
    const { storeModule, storeHost } = await import("../src/module");
    const m = createTestModuleContext({ home });
    storeHost.set({ openFolder: () => {} });
    await storeModule.start?.(m);
    const list = storeModule.routes.find((r: RouteImpl) => r.def.id === "backup.list") as RouteImpl;
    expect(await list.handler({}, {} as never)).toEqual([]);
    m.dispose();
  });
});
