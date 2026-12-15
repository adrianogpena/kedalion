import { createDiff, type Diff, type DiffConfig } from "../../../editor/src/diff";
import type { FileGit, TraceFilesReply } from "@kedalion/contract/agents";
import { agentsTrajectoryStrings as S } from "@kedalion/strings";
import { h, icon } from "./dom";
import { type FileEntry, type FileFilter, type Step, fileKey, filesOf, filterFiles, isPrompt } from "./model";

const FILE_TONE: Record<string, string> = { created: "nc-tone-ok", modified: "nc-tone-info", deleted: "nc-tone-crit" };
const GIT_TONE: Record<string, string> = { modified: "nc-tone-warn", untracked: "nc-tone-info", added: "nc-tone-ok", deleted: "nc-tone-crit", conflict: "nc-tone-crit" };

export interface FilesOptions {
  steps: Step[];
  /** `agents.trace.files` reply; undefined while loading or when it failed (no git/disk badges then). */
  info?: TraceFilesReply | undefined;
  /** Test seam: the diff factory (default: editor `createDiff`). */
  diff?: (el: HTMLElement, config: DiffConfig) => Diff;
  /** Paths to open at once (the step menu's "Files tab"). */
  reveal?: string;
}

export interface FilesView {
  el: HTMLElement;
  destroy(): void;
}

function lookup<T>(map: Record<string, T> | undefined, file: string): T | undefined {
  if (!map) return undefined;
  if (map[file] !== undefined) return map[file];
  const k = fileKey(file);
  for (const [p, v] of Object.entries(map)) if (fileKey(p) === k) return v;
  return undefined;
}

function badge(text: string, tone: string | undefined, title?: string): HTMLElement {
  return h("span", { class: `nc-badge ${tone ?? ""}`.trim(), ...(tone ? {} : { "data-variant": "quiet" }), title }, text);
}

export function filesView(o: FilesOptions): FilesView {
  const diffs: Diff[] = [];
  const make = o.diff ?? createDiff;
  const all = filesOf(o.steps);
  const prompts = o.steps.map((s, i) => (isPrompt(s) ? i : -1)).filter((i) => i >= 0);
  let kind: FileFilter = "all";
  let turn: number | undefined;

  const root = h("div", { class: "tj-files" });
  const list = h("div", { class: "tj-filelist" });
  const bar = h("div", { class: "tj-bar" });

  const seg = h("fieldset", { class: "nc-seg" }, h("legend", { class: "nc-sr" }, S.files.shown));
  for (const v of ["all", "edited", "read", "shell"] as const) {
    const input = h("input", { type: "radio", name: "fk", value: v, ...(v === kind ? { checked: true } : {}) });
    input.addEventListener("change", () => {
      kind = v;
      draw();
    });
    seg.append(h("label", {}, input, S.files[v]));
  }
  const turnSel = h("select", { class: "nc-input", "aria-label": S.files.turn }, h("option", { value: "" }, S.files.allTurns));
  prompts.forEach((p, n) => turnSel.append(h("option", { value: String(p) }, `${n + 1}. ${o.steps[p]!.label.slice(0, 50)}`)));
  turnSel.addEventListener("change", () => {
    turn = turnSel.value === "" ? undefined : Number(turnSel.value);
    draw();
  });
  bar.append(seg, turnSel);
  root.append(bar, list);

  const releaseDiffs = () => {
    for (const d of diffs.splice(0)) d.destroy();
  };

  const fillBody = (f: FileEntry, body: HTMLElement) => {
    for (const e of f.edits) {
      const box = h("div", { class: "tj-diff", ...(e.error ? { "data-error": "" } : {}) });
      if (e.error) box.append(h("p", { class: "tj-meta" }, S.files.failedEdit));
      const host = h("div", { class: "tj-diffhost" });
      box.append(host);
      body.append(box);
      diffs.push(make(host, { before: e.old, after: e.new, mode: "inline", ...(f.file.includes(".") ? { language: f.file.split(".").pop()! } : {}) }));
    }
    if (f.ranges.length) body.append(h("p", {}, h("span", { class: "nc-label" }, S.files.read2), ` ${f.ranges.join(", ")}`));
    if (f.shell.length) {
      body.append(h("p", { class: "nc-label" }, S.files.shellHeading), h("pre", { class: "tj-code" }, f.shell.map((s) => S.files.shellOp(s.op)).join("\n")));
    }
  };

  const row = (f: FileEntry): HTMLElement => {
    const git = lookup(o.info?.status, f.file) as FileGit | undefined;
    const disk = lookup(o.info?.disk, f.file);
    const d = h("details", { class: "tj-file", "data-path": f.file, "data-kind": f.kind });
    const summary = h(
      "summary",
      {},
      icon("chevron-right"),
      h("span", { class: "nc-trunc tj-path" }, f.file),
      badge(S.files.state[f.kind] ?? f.kind, FILE_TONE[f.kind]),
      f.added || f.removed ? h("span", { class: "tj-counts", "data-added": String(f.added), "data-removed": String(f.removed) }, S.files.counts(f.added, f.removed)) : null,
      git ? badge(S.files.git(git), GIT_TONE[git], S.files.gitTitle) : null,
      disk ? badge(disk, "nc-tone-warn", S.files.diskTitle) : null,
    );
    d.append(summary);
    let filled = false;
    const body = h("div", { class: "tj-filebody" });
    d.append(body);
    const fill = () => {
      if (filled) return;
      filled = true;
      fillBody(f, body);
    };
    d.addEventListener("toggle", () => {
      if (d.open) fill();
    });
    if (o.reveal && fileKey(o.reveal) === fileKey(f.file)) {
      d.open = true;
      fill();
    }
    return d;
  };

  function draw() {
    releaseDiffs();
    const shown = filterFiles(all, kind, turn);
    list.replaceChildren(...(shown.length ? shown.map(row) : [h("p", { class: "tj-none" }, S.nothingMatches)]));
  }

  if (!all.length) {
    return { el: h("p", { class: "tj-none" }, S.noFiles), destroy() {} };
  }
  draw();
  return { el: root, destroy: releaseDiffs };
}
