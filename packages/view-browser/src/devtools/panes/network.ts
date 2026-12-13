import { networkTable } from "@kedalion/nocturne/devtools-network.js";
import type { BrowserNetworkEntry } from "@kedalion/contract/browser";
import { RpcError } from "../../../../ui/src/core/rpc";
import { signal, type Signal } from "../../../../ui/src/core/signal";
import "../../css/devtools-network.css";
import { createMenuHost } from "../../overlays/menu";
import { networkStrings as S } from "../../strings/devtools-network";
import { copyText } from "../../toolbar/menu";
import { countSinceMark, DEFAULT_PENDING_SECS, filterRows, formatSize, formatTime, isStuck, pendingAge, typeGroup, type NetMark } from "../netview";
import type { DevtoolsCtx } from "../types";
import { copyAsCurl, mountNetworkDetail } from "./detail";

const OPS_DEBOUNCE_MS = 300;
const TYPES = ["all", "xhr", "doc", "js", "css", "img", "other"] as const;

function nameOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split("/").filter(Boolean).pop() || u.host;
  } catch {
    return url;
  }
}

/**
 * The list; mounts `mountNetworkDetail` for the selected row. Spec: browser.md L321-322.
 * `detail` is replaced by tests.
 */
export function mountNetwork(el: HTMLElement, dt: DevtoolsCtx, visible: Signal<boolean>, detail = { mountNetworkDetail, copyAsCurl }): () => void {
  const ctx = dt.browser;
  const { logs } = dt;
  const c = S.columns;
  el.classList.add("br-dt-net");
  el.innerHTML =
    `<div class="nc-devtools-bar">` +
    `<select class="nc-input" data-type aria-label="${S.typeLabel}">${TYPES.map((t) => `<option value="${t}">${S.types[t]}</option>`).join("")}</select>` +
    `<input class="nc-input" type="search" data-url spellcheck="false" placeholder="${S.filterUrl}" aria-label="${S.filterUrl}">` +
    `<input class="nc-input" type="search" data-body spellcheck="false" placeholder="${S.searchBodies}" aria-label="${S.searchBodiesLabel}">` +
    `</div><div class="nc-devtools-bar">` +
    `<button class="nc-btn" data-size="sm" type="button" data-mark title="${S.markTitle}">${S.mark}</button>` +
    `<label class="nc-check"><input type="checkbox" data-since disabled> ${S.sinceMark}</label>` +
    `<span data-after role="status"></span>` +
    `<label class="nc-check"><input type="checkbox" data-pendonly> ${S.pendingOnly}</label>` +
    `<input class="nc-input br-dt-net-secs" type="number" min="1" data-secs value="${DEFAULT_PENDING_SECS}" title="${S.pendingOver}" aria-label="${S.pendingOver}"> ${S.pendingUnit}` +
    `<span class="nc-devtools-grow"></span>` +
    `<label class="nc-check"><input type="checkbox" data-preserve> ${S.preserve}</label>` +
    `<button class="nc-btn" data-size="sm" type="button" data-clear>${S.clear}</button>` +
    `<button class="nc-btn" data-size="sm" type="button" data-har title="${S.exportHarTitle}" disabled>${S.exportHar}</button>` +
    `</div><div class="nc-devtools-scroll"><table class="nc-devtools-table" hidden><thead><tr>` +
    `<th>${c.name}</th><th>${c.method}</th><th>${c.status}</th><th>${c.type}</th><th class="num">${c.size}</th><th class="num">${c.time}</th><th>${c.operations}</th>` +
    `</tr></thead><tbody></tbody></table><div class="nc-devtools-msg">${S.empty}</div></div>` +
    `<div class="nc-devtools-detail" hidden></div>`;

  const q = <E extends HTMLElement = HTMLInputElement>(selector: string) => el.querySelector<E>(selector)!;
  const typeSelect = q<HTMLSelectElement>("[data-type]");
  const urlInput = q("[data-url]");
  const bodyInput = q("[data-body]");
  const sinceBox = q("[data-since]");
  const after = q<HTMLElement>("[data-after]");
  const pendingBox = q("[data-pendonly]");
  const secsInput = q("[data-secs]");
  const preserveBox = q("[data-preserve]");
  const harButton = q<HTMLButtonElement>("[data-har]");
  const tableEl = q<HTMLTableElement>("table");
  const empty = q<HTMLElement>(".nc-devtools-msg");
  const detailEl = q<HTMLElement>(".nc-devtools-detail");

  const menu = createMenuHost();
  const entry = signal<BrowserNetworkEntry | undefined>(undefined);
  const bodySearch = signal("");
  let selected: number | undefined;
  let mark: NetMark | null = null;
  let ops: Record<string, string> = {};
  let bodyIds: ReadonlySet<number> | null = null;
  let highlighted = "";
  let asked = "";
  let sent = 0;
  let applied = 0;
  let opsError = false;
  let opsTimer: ReturnType<typeof setTimeout> | undefined;
  let tick: ReturnType<typeof setInterval> | undefined;
  let disposeDetail: (() => void) | undefined;
  let disposed = false;

  const table = networkTable(tableEl, {
    onSelect: (row: { id: number }) => select(row.id),
    onMenu: (row: { id: number }, at: { x: number; y: number }, tr: HTMLElement) => rowMenu(row.id, at, tr),
  });

  const find = (id: number) => logs.network.get().find((e) => e.id === id);

  const report = (e: unknown, fallback: string): void => {
    const text = e instanceof Error && e.message ? e.message : fallback;
    if (e instanceof RpcError && (e.kind === "invalid" || e.kind === "forbidden" || e.kind === "notfound")) ctx.notice(text);
    else ctx.error(text);
  };

  const stopTick = (): void => {
    clearInterval(tick);
    tick = undefined;
  };

  const select = (id: number | undefined): void => {
    selected = id;
    if (id !== undefined && !disposeDetail) {
      disposeDetail = detail.mountNetworkDetail(detailEl, dt, { entry, bodySearch, onClose: close });
    }
    render();
  };

  const close = (): void => {
    const id = selected;
    select(undefined);
    tableEl.querySelector<HTMLElement>(`tr[data-key="${id}"]`)?.focus();
  };

  const scheduleOps = (restart: boolean): void => {
    if (opsTimer !== undefined) {
      if (!restart) return;
      clearTimeout(opsTimer);
    }
    opsTimer = setTimeout(() => void askOps(), OPS_DEBOUNCE_MS);
  };

  const askOps = async (): Promise<void> => {
    opsTimer = undefined;
    const tab = ctx.store.activeId.get();
    const text = bodySearch.get();
    if (tab === undefined || !visible.get() || !logs.network.get().length) {
      asked = "";
      return;
    }
    const n = ++sent;
    const stale = () => disposed || n < applied || tab !== ctx.store.activeId.get() || text !== bodySearch.get();
    try {
      const r = await ctx.call("network.ops", text ? { tab, text } : { tab });
      if (stale()) return;
      applied = n;
      ops = r.ops ?? {};
      bodyIds = text && r.matches ? new Set(r.matches) : null;
      if (opsError) ctx.error(undefined);
      opsError = false;
      render();
    } catch (e) {
      // Without a body search only the Operations column is missing, so it stays quiet.
      if (stale() || !text) return;
      opsError = true;
      report(e, S.searchFailed);
    }
  };

  function render(): void {
    if (disposed || !visible.get()) return;
    const entries = logs.network.get();
    const now = Date.now();
    const secs = Math.max(1, Number(secsInput.value) || DEFAULT_PENDING_SECS);
    const text = urlInput.value.trim();
    const type = typeSelect.value;
    const shown = filterRows(entries, {
      text,
      matchType: (e) => type === "all" || typeGroup(e) === type,
      bodyIds,
      mark,
      sinceMark: sinceBox.checked,
      pendingOnly: pendingBox.checked,
      now,
      pendingSecs: secs,
    });

    const current = selected === undefined ? undefined : find(selected);
    if (!current) selected = undefined;
    detailEl.hidden = !current;
    entry.set(current);

    if (text !== highlighted) table.highlight((highlighted = text));
    table.set(
      shown.map((e) => {
        const age = pendingAge(e, now);
        return {
          id: e.id,
          name: nameOf(e.url),
          url: e.url,
          method: e.method,
          status: e.failed ? S.failed : e.status === undefined ? "" : String(e.status),
          type: e.type ?? "",
          size: e.done ? formatSize(e.size) : "",
          time: age === undefined ? formatTime(e.timing) : S.pendingAge(age),
          ops: ops[e.id] ?? "",
          failed: !!e.failed || (e.status !== undefined && e.status >= 400),
          pending: !e.done,
          stuck: isStuck(e, now, secs),
        };
      }),
    );
    table.select(selected ?? null);
    tableEl.hidden = shown.length === 0;
    empty.hidden = shown.length > 0;
    sinceBox.disabled = !mark;
    after.textContent = mark ? S.afterMark(countSinceMark(entries, mark)) : "";
    harButton.disabled = entries.length === 0;

    if (!shown.some((e) => pendingAge(e, now) !== undefined)) stopTick();
    else tick ??= setInterval(render, 1000);

    const list = `${ctx.store.activeId.get()}|${entries.length}|${entries.at(-1)?.id}|${entries.filter((e) => e.done).length}`;
    if (list !== asked) {
      asked = list;
      scheduleOps(false);
    }
  }

  const rowMenu = (id: number, at: { x: number; y: number }, tr: HTMLElement): void => {
    const e = find(id);
    if (!e) return;
    menu.open(
      [
        { label: S.details, run: () => select(id) },
        {
          label: S.copyUrl,
          run: () =>
            void copyText(e.url).then(
              () => ctx.notice(S.copied),
              () => ctx.error(S.copyFailed),
            ),
        },
        { label: S.copyCurl, run: () => void detail.copyAsCurl(dt, e) },
      ],
      at,
      tr,
    );
  };

  const exportHar = async (): Promise<void> => {
    const tab = ctx.store.activeId.get();
    if (tab === undefined) return;
    try {
      const r = await ctx.call("har.export", { tab });
      ctx.notice(S.harSaved(r.path));
      ctx.error(undefined);
    } catch (e) {
      report(e, S.harFailed);
    }
  };

  typeSelect.addEventListener("change", () => render());
  urlInput.addEventListener("input", () => render());
  secsInput.addEventListener("input", () => render());
  sinceBox.addEventListener("change", () => render());
  pendingBox.addEventListener("change", () => render());
  bodyInput.addEventListener("input", () => {
    const text = bodyInput.value.trim();
    if (text === bodySearch.get()) return;
    bodySearch.set(text);
    if (!text) bodyIds = null;
    render();
    scheduleOps(true);
  });
  // The box follows the server's flag, not the click.
  preserveBox.addEventListener("change", () => {
    const on = preserveBox.checked;
    preserveBox.checked = logs.preserve.get();
    void logs.setPreserve(on);
  });
  preserveBox.checked = logs.preserve.get();
  q("[data-mark]").addEventListener("click", () => {
    mark = { id: logs.network.get().reduce((max, e) => Math.max(max, e.id), 0), ts: Date.now() };
    render();
  });
  q("[data-clear]").addEventListener("click", () => {
    select(undefined);
    void logs.clear("network");
  });
  harButton.addEventListener("click", () => void exportHar());

  const offs = [
    logs.network.subscribe(() => render()),
    logs.preserve.subscribe((on) => (preserveBox.checked = on)),
    ctx.store.activeId.subscribe(() => {
      menu.closeAll();
      selected = undefined;
      entry.set(undefined);
      detailEl.hidden = true;
      mark = null;
      sinceBox.checked = false;
      ops = {};
      bodyIds = null;
      asked = "";
      render();
    }),
    visible.subscribe((on) => {
      if (on) return render();
      stopTick();
      menu.closeAll();
    }),
  ];
  render();

  return () => {
    disposed = true;
    for (const off of offs) off();
    stopTick();
    clearTimeout(opsTimer);
    menu.closeAll();
    disposeDetail?.();
  };
}
