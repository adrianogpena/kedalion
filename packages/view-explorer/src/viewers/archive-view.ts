/** The entries of an archive (explorer.md, Archives): filter, sortable sticky header, indent in archive order. Read-only. */
import type { ArchiveEntry } from "@kedalion/contract/explorer";
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { fmtBytes } from "@kedalion/nocturne/time-and-size-formatting.js";
import { fileIcon, folderIcon } from "../model/icons";
import { explorerPreviewStrings as previewStrings } from "@kedalion/strings";
import type { Viewer } from "./frame";

const S = previewStrings.archive;
const FILTER_DELAY = 120;
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

export type ArchiveColumn = "size" | "mtime";
/** `null` is archive order. */
export type ArchiveSort = { key: ArchiveColumn; dir: 1 | -1 } | null;

/** A size or date header goes descending, ascending, then back to archive order; Name is archive order. */
export function nextArchiveSort(sort: ArchiveSort, key: ArchiveColumn | "name"): ArchiveSort {
  if (key === "name") return null;
  if (sort?.key !== key) return { key, dir: -1 };
  return sort.dir === -1 ? { key, dir: 1 } : null;
}

export function archiveRows(entries: readonly ArchiveEntry[], filter: string, sort: ArchiveSort): readonly ArchiveEntry[] {
  const q = filter.trim().toLowerCase();
  const rows = q ? entries.filter((e) => e.path.toLowerCase().includes(q)) : entries;
  return sort ? [...rows].sort((a, b) => (a[sort.key] - b[sort.key]) * sort.dir) : rows;
}

const icon = (name: string) => html`<svg class="nc-icon" aria-hidden="true"><use href="#${name}"/></svg>`;

function row(e: ArchiveEntry, flat: boolean) {
  const path = e.path.replace(/\/+$/, "");
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const depth = flat ? 0 : path.split("/").length - 1;
  return html`<li ${e.dir ? "data-dir" : "data-file"}><span class="nc-fv-arch-name" data-depth="${depth}">${icon(e.dir ? folderIcon(name) : fileIcon(name))}<b>${name}${
    e.dir ? "/" : ""
  }</b>${flat && slash >= 0 ? html`<em>${path.slice(0, slash + 1)}</em>` : ""}</span><span class="nc-fv-arch-num">${e.dir ? "" : fmtBytes(e.size)}</span><span class="nc-fv-arch-num ex-dim">${
    e.mtime ? DATE.format(e.mtime) : "—"
  }</span><span class="nc-fv-arch-lock">${e.encrypted ? html`<svg class="nc-icon" role="img" aria-label="${S.encrypted}"><use href="#i-lock"/></svg>` : ""}</span></li>`;
}

export const archiveViewer: Viewer = async (ctx) => {
  const { entries, truncated } = await ctx.state.deps.call("files.archive", { root: ctx.ref.project, path: ctx.ref.path });
  if (ctx.signal.aborted) return;
  const files = entries.filter((e) => !e.dir);
  const unpacked = fmtBytes(files.reduce((sum, e) => sum + e.size, 0));
  const columns = [["name", S.name], ["size", S.size], ["mtime", S.modified]] as const;
  render(
    ctx.host,
    html`<div class="ex-strip"><input class="nc-input ex-arch-filter" type="search" placeholder="${S.filter}" aria-label="${S.filter}"><span class="ex-table-sum"></span></div>${
      truncated ? html`<div class="ex-banners">${bannerHtml({ key: "archive", tone: "info", title: "", text: S.truncated })}</div>` : ""
    }<div class="ex-scroll ex-flush" tabindex="0"><div class="nc-fv-arch"><div class="nc-fv-arch-head">${columns.map(
      ([key, label]) => html`<button type="button" class="nc-fv-sort" data-key="${key}">${label}</button>`,
    )}<span></span></div><ul></ul><p class="nc-fv-arch-none" hidden>${S.none}</p></div></div>`,
  );
  const input = ctx.host.querySelector("input")!;
  const list = ctx.host.querySelector("ul")!;
  const head = ctx.host.querySelector<HTMLElement>(".nc-fv-arch-head")!;
  let sort: ArchiveSort = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function draw(): void {
    const filter = input.value.trim();
    const rows = archiveRows(entries, filter, sort);
    const flat = !!filter || !!sort;
    render(list, html`${rows.map((e) => row(e, flat))}`);
    // The app's CSP blocks `style` attributes; the property is allowed.
    if (!flat) for (const el of list.querySelectorAll<HTMLElement>("[data-depth]")) el.style.setProperty("--d", el.dataset.depth!);
    for (const button of head.querySelectorAll("button")) {
      const key = button.dataset.key!;
      const on = key === (sort?.key ?? "name");
      button.setAttribute("aria-sort", !on ? "none" : sort?.dir === -1 ? "descending" : "ascending");
    }
    ctx.host.querySelector<HTMLElement>(".nc-fv-arch-none")!.hidden = rows.length > 0;
    ctx.host.querySelector(".ex-table-sum")!.textContent = S.summary(rows.length, entries.length, files.length, unpacked);
  }

  head.addEventListener("click", (e) => {
    const key = (e.target as Element).closest<HTMLElement>("button[data-key]")?.dataset.key as ArchiveColumn | "name" | undefined;
    if (!key) return;
    sort = nextArchiveSort(sort, key);
    draw();
  });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(draw, FILTER_DELAY);
  });
  draw();
  ctx.status(S.kind);
  return { focus: () => input.focus(), destroy: () => clearTimeout(timer) };
};
