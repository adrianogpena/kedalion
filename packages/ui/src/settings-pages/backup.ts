import { html, raw } from "@kedalion/nocturne/escaping.js";
import { route } from "../core/router";
import { rpc, RpcError, type RouteShape } from "../core/rpc";
import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../core/services";
import { onAsk } from "../core/socket";
import { settingsDataStrings as D } from "../strings/settings-data";
import { messageOf } from "./info";

const S = D.backup;
const LOAD_KEY = "settings.data.backup.load";
const ERR_KEY = "settings.data.backup";

export type Backup = { id: string; createdAt: string; hasVault: boolean; sizeBytes: number };

export type BackupCalls = {
  list(): Promise<Backup[]>;
  vaultAvailable(): Promise<boolean>;
  now(): Promise<{ id: string }>;
  exportVault(passphrase: string): Promise<{ id: string; unreadable: number }>;
  restore(id: string): Promise<unknown>;
  openFolder(): Promise<unknown>;
};

export type BackupDeps = {
  calls?: BackupCalls;
  notify?: Pick<Notify, "notice" | "errorBar">;
  ask?: Pick<Ask, "confirm">;
  onAsk?: typeof onAsk;
};

const post = async <T>(id: string, input: Record<string, unknown> = {}): Promise<T> =>
  (await rpc<RouteShape>(id, input as never)) as T;

export const backupCalls: BackupCalls = {
  list: () => post("backup.list"),
  vaultAvailable: async () => (await post<{ available: boolean }>("data.vault.status")).available,
  now: () => post("backup.now"),
  exportVault: (passphrase) => post("backup.exportVault", { passphrase }),
  restore: (id) => post("backup.restore", { id }),
  openFolder: () => post("backup.openFolder"),
};

const two = (n: number): string => String(n).padStart(2, "0");

export function backupDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function backupSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Settings > Data > Backup: vault status, back up, export, restore. Returns the cleanup. */
export function mountBackup(host: HTMLElement, deps: BackupDeps = {}): () => void {
  const calls = deps.calls ?? backupCalls;
  const out = deps.notify ?? realNotify;
  const ask = deps.ask ?? realAsk;

  let list: Backup[] | undefined;
  let vault: boolean | undefined;
  let busy = false;
  let dead = false;

  const root = document.createElement("div");
  host.append(root);

  const rowHtml = (b: Backup) =>
    html`<div class="sp-line" data-id="${b.id}"><div><span><b>${backupDate(b.createdAt)}</b> <span class="sp-faint">${backupSize(b.sizeBytes)}</span>${b.hasVault ? html` <span class="nc-badge" data-variant="quiet">${S.vaultChip}</span>` : ""}${/-pre-v\d+/.test(b.id) ? html` <span class="nc-badge" data-variant="quiet">${S.preChip}</span>` : ""}</span><span class="sp-mono sp-faint">${b.id}</span></div><div class="sp-actions"><button class="nc-btn" data-size="sm" type="button" data-act="restore" data-arg="${b.id}" ${busy ? raw("disabled") : ""}>${S.restore}</button></div></div>`;

  function draw(): void {
    if (dead) return;
    const off = busy ? raw("disabled") : "";
    root.innerHTML = String(
      html`<p class="st-intro">${S.intro}</p>${
        vault === undefined ? "" : html`<p class="${vault ? "sp-muted" : "sp-warn"}" data-vault>${vault ? S.vaultOk : S.vaultMissing}</p>`
      }<div class="sp-bar"><button class="nc-btn" type="button" data-act="now" ${off}>${S.now}</button><small class="sp-faint">${S.noSecrets}</small><span class="sp-grow"></span><button class="nc-btn" type="button" data-act="export" ${busy || !vault ? raw("disabled") : ""}>${S.exportVault}</button><button class="nc-btn" type="button" data-act="folder" ${off}>${S.openFolder}</button></div><h3>${S.list}</h3>${
        list === undefined
          ? ""
          : list.length === 0
            ? html`<p class="sp-faint">${S.empty}</p>`
            : html`<div class="sp-list">${list.map(rowHtml)}</div>`
      }`,
    );
  }

  async function load(): Promise<void> {
    try {
      const [backups, available] = await Promise.all([calls.list(), calls.vaultAvailable()]);
      if (dead) return;
      list = [...backups].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      vault = available;
      out.errorBar(LOAD_KEY, undefined);
    } catch (e) {
      if (dead) return;
      out.errorBar(LOAD_KEY, S.loadFailed(messageOf(e)));
    }
    draw();
  }

  /** One request at a time; a failure goes to the error bar. */
  async function run(fn: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    out.errorBar(ERR_KEY, undefined);
    draw();
    try {
      await fn();
    } catch (e) {
      out.errorBar(ERR_KEY, e instanceof RpcError && e.kind === "invalid" ? e.message : S.failed(messageOf(e)));
    }
    busy = false;
    draw();
  }

  const backUp = (): Promise<void> =>
    run(async () => {
      const { id } = await calls.now();
      out.notice(S.created(id));
      await load();
    });

  async function exportVault(): Promise<void> {
    if (busy) return;
    const r = await ask.confirm({ title: S.exportTitle, message: S.exportMessage, ok: S.exportOk, input: "newPassphrase" });
    if (!r.ok || !r.value || dead) return;
    const passphrase = r.value;
    await run(async () => {
      const done = await calls.exportVault(passphrase);
      out.notice(S.exported(done.id));
      if (done.unreadable > 0) out.errorBar(ERR_KEY, S.unreadable(done.unreadable));
      await load();
    });
  }

  async function restore(id: string): Promise<void> {
    const b = list?.find((x) => x.id === id);
    if (!b || busy) return;
    const r = await ask.confirm({
      title: S.restoreTitle,
      message: S.restoreMessage(backupDate(b.createdAt), b.hasVault),
      ok: S.restore,
      danger: true,
    });
    if (!r.ok || dead) return;
    await run(async () => {
      await calls.restore(b.id);
    });
  }

  const onClick = (ev: Event): void => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case "now":
        void backUp();
        break;
      case "export":
        void exportVault();
        break;
      case "folder":
        void run(async () => {
          await calls.openFolder();
        });
        break;
      case "restore":
        void restore(b.dataset.arg ?? "");
        break;
    }
  };
  root.addEventListener("click", onClick);

  /** The server says here that the quit after Restore was cancelled. */
  const offNotice = (deps.onAsk ?? onAsk)("ui.notice", async (body) => {
    if (typeof body.text === "string") out.notice(body.text);
    return { ok: true };
  });

  let shown = route.get().view === "settings";
  const offRoute = route.subscribe((r) => {
    const now = r.view === "settings";
    if (now && !shown) void load();
    shown = now;
  });

  draw();
  void load();

  return () => {
    dead = true;
    offRoute();
    offNotice();
    out.errorBar(LOAD_KEY, undefined);
    out.errorBar(ERR_KEY, undefined);
    root.remove();
  };
}
