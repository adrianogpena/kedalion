import { afterEach, expect, test } from "bun:test";
import { RpcError } from "../../src/core/rpc";
import type { ConfirmOptions } from "../../src/core/services";
import { mountBackup, type BackupCalls } from "../../src/settings-pages/backup";
import { useDom } from "../dom";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
});

async function mount(opts: { available?: boolean; confirm?: boolean; unreadable?: number; fail?: RpcError; empty?: boolean } = {}) {
  const calls: [string, unknown?][] = [];
  const notices: string[] = [];
  const bars: (string | undefined)[] = [];
  const questions: ConfirmOptions[] = [];
  let pushed: ((body: Record<string, unknown>) => Promise<unknown>) | undefined;
  const fake: BackupCalls = {
    list: async () =>
      opts.empty ? [] : [{ id: "20261206-081100", createdAt: "2026-12-06T08:11:00.000Z", hasVault: true, sizeBytes: 25_000_000 }],
    vaultAvailable: async () => opts.available ?? true,
    now: async () => {
      calls.push(["now"]);
      return { id: "20261214-120000" };
    },
    exportVault: async (passphrase) => {
      calls.push(["export", passphrase]);
      return { id: "20261214-120001", unreadable: opts.unreadable ?? 0 };
    },
    restore: async (id) => {
      calls.push(["restore", id]);
      if (opts.fail) throw opts.fail;
    },
    openFolder: async () => void calls.push(["folder"]),
  };
  const host = document.createElement("div");
  document.body.append(host);
  stop = mountBackup(host, {
    calls: fake,
    notify: { notice: (t) => void notices.push(t), errorBar: (_k, t) => void bars.push(t) },
    ask: {
      confirm: async (q) => {
        questions.push(q);
        return { ok: opts.confirm ?? true, value: "secret" };
      },
    },
    onAsk: (_topic, handler) => {
      pushed = handler as typeof pushed;
      return () => {};
    },
  });
  await flush();
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T;
  const click = async (act: string) => {
    $(`[data-act="${act}"]`).click();
    await flush();
  };
  return { host, $, click, calls, notices, bars, questions, push: (b: Record<string, unknown>) => pushed!(b) };
}

test("shows the vault status and the backups", async () => {
  const p = await mount();
  expect(p.host.textContent).toContain("Secrets are stored encrypted.");
  expect(p.host.textContent).toContain("23.8 MB");
  expect(p.host.textContent).toContain("vault");
});

test("without a secret store Export vault is disabled", async () => {
  const p = await mount({ available: false, empty: true });
  expect(p.host.textContent).toContain("The secret store is not available.");
  expect(p.host.textContent).toContain("No backups yet.");
  expect(p.$<HTMLButtonElement>('[data-act="export"]').disabled).toBe(true);
});

test("back up now and open folder", async () => {
  const p = await mount();
  await p.click("now");
  await p.click("folder");
  expect(p.calls.map((c) => c[0])).toEqual(["now", "folder"]);
  expect(p.notices).toEqual(["Backup created: 20261214-120000"]);
});

test("export sends the passphrase and reports unreadable secrets", async () => {
  const p = await mount({ unreadable: 2 });
  await p.click("export");
  expect(p.questions[0]!.input).toBe("newPassphrase");
  expect(p.calls).toEqual([["export", "secret"]]);
  expect(p.notices).toEqual(["Vault exported to 20261214-120001"]);
  expect(p.bars).toContain("Exported; 2 secrets could not be read.");
});

test("restore asks first and names the vault passphrase", async () => {
  const p = await mount();
  await p.click("restore");
  expect(p.questions[0]!.danger).toBe(true);
  expect(p.questions[0]!.message).toContain("You will be asked for the vault passphrase.");
  expect(p.calls).toEqual([["restore", "20261206-081100"]]);
});

test("a declined restore calls nothing", async () => {
  const p = await mount({ confirm: false });
  await p.click("restore");
  expect(p.calls).toEqual([]);
});

test("a refused restore shows the server text in the error bar", async () => {
  const fail = new RpcError(400, "invalid", "backupNewer", "This backup is from a newer Kedalion.");
  const p = await mount({ fail });
  await p.click("restore");
  expect(p.bars).toContain("This backup is from a newer Kedalion.");
});

test("a pushed notice goes to the notice line", async () => {
  const p = await mount();
  await p.push({ text: "Restore cancelled." });
  expect(p.notices).toEqual(["Restore cancelled."]);
});
