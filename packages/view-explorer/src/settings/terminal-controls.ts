/** Custom controls of the Terminal settings page: default profile, profiles and shell paths. */
import { SHELL_IDS, type TerminalProfile, type TerminalProfileInfo } from "../../../contract/src/terminal-protocol";
import { rpc, type RouteShape } from "../../../ui/src/core/rpc";
import { ask } from "../../../ui/src/core/services";
import { formatArgs } from "../../../ui/src/settings/model";
import type { CustomContext } from "../../../ui/src/settings/row-extras";
import { terminalSettingsStrings as S } from "../strings/terminal-settings";
import { button, fillSelect, h, select } from "./dom";
import { openProfileDialog, shellName } from "./profile-dialog";

export interface TerminalSettingsDeps {
  /** Default `terminal.shells`. */
  shells?: () => Promise<string[]>;
  /** Default `terminal.profiles`. */
  listProfiles?: () => Promise<TerminalProfileInfo[]>;
}

const post = async <T>(id: string): Promise<T> => (await rpc<RouteShape>(id, {})) as T;

const savedOf = (value: unknown): TerminalProfile[] => (Array.isArray(value) ? (value as TerminalProfile[]) : []);

/** Equality that ignores key order: the server returns the parsed value. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Saves and tells why not: the page puts the server's message on the row of the key. */
async function saveChecked(doc: Document, ctx: CustomContext, next: unknown): Promise<string | undefined> {
  await ctx.save(next);
  if (same(ctx.get(ctx.key), next)) return undefined;
  return doc.getElementById(`set-${ctx.key}`)?.querySelector(".st-err")?.textContent || S.errors.notSaved;
}

export function defaultProfileControl(deps: TerminalSettingsDeps) {
  const list = deps.listProfiles ?? (() => post<TerminalProfileInfo[]>("terminal.profiles"));
  let known: TerminalProfileInfo[] = [];
  return (host: HTMLElement, ctx: CustomContext): (() => void) => {
    let dead = false;
    const value = String(ctx.value ?? "auto");
    const options = (): [string, string][] => {
      const out: [string, string][] = [["auto", S.auto]];
      for (const p of known) out.push([p.id, p.available ? p.name : S.unavailable(p.name)]);
      if (!out.some(([id]) => id === value)) out.push([value, known.length ? S.unavailable(value) : value]);
      return out;
    };
    const [wrap, el] = select(host.ownerDocument, { id: `in-${ctx.key}` }, options(), value);
    el.addEventListener("change", () => void ctx.save(el.value));
    host.append(wrap);
    void list().then(
      (next) => {
        known = next;
        if (!dead) fillSelect(el, options(), value);
      },
      () => {},
    );
    return () => {
      dead = true;
    };
  };
}

export function profilesControl(deps: TerminalSettingsDeps) {
  const shells = deps.shells ?? (() => post<string[]>("terminal.shells"));
  let known: string[] = [];
  return (host: HTMLElement, ctx: CustomContext): void => {
    const doc = host.ownerDocument;
    const list = savedOf(ctx.value);
    host.closest(".nc-setrow")?.setAttribute("data-wide", "");
    void shells().then(
      (next) => (known = next),
      () => {},
    );
    const open = (old?: TerminalProfile) =>
      openProfileDialog(doc, { list, old, shells: known, save: (next) => saveChecked(doc, ctx, next) });
    const remove = async (p: TerminalProfile) => {
      const r = await ask.confirm({ title: S.deleteTitle(p.id), message: S.deleteText, ok: S.remove, danger: true });
      if (r.ok) await ctx.save(savedOf(ctx.get(ctx.key)).filter((x) => x.id !== p.id));
    };

    const lines = list.map((p) => {
      const badge = (text: string) => h(doc, "span", { class: "nc-badge", "data-variant": "quiet" }, text);
      const env = Object.keys(p.env ?? {});
      const detail = [p.command || p.shell, formatArgs(p.args ?? []), env.length ? S.env(env.join(", ")) : ""].filter(Boolean).join(" ");
      const edit = button(doc, S.edit, { "data-size": "sm", "data-edit": p.id });
      edit.addEventListener("click", () => open(p));
      const del = button(doc, S.remove, { "data-size": "sm", "data-variant": "danger", "data-delete": p.id });
      del.addEventListener("click", () => void remove(p));
      return h(
        doc,
        "div",
        { class: "tset-line" },
        h(
          doc,
          "div",
          { class: "tset-main" },
          h(
            doc,
            "span",
            {},
            h(doc, "b", {}, p.name || p.id),
            " ",
            h(doc, "code", {}, p.id),
            " ",
            badge(p.shell === "custom" ? S.customCommand : S.shellBadge(p.shell)),
            ...(p.hidden ? [" ", badge(S.hiddenBadge)] : []),
          ),
          h(doc, "code", {}, detail),
        ),
        edit,
        del,
      );
    });
    const add = button(doc, S.addProfile, { "data-size": "sm", "data-add": "" });
    add.disabled = list.length >= 50;
    add.addEventListener("click", () => open());
    host.append(
      h(doc, "div", { class: "tset-list" }, ...(lines.length ? lines : [h(doc, "span", {}, S.noProfiles)]), h(doc, "div", {}, add)),
    );
  };
}

export function shellPathsControl() {
  /** The unsaved add row, kept over redraws. */
  const draft = { id: "", path: "" };
  return (host: HTMLElement, ctx: CustomContext): void => {
    const doc = host.ownerDocument;
    const map = { ...((ctx.value ?? {}) as Record<string, string>) };
    host.closest(".nc-setrow")?.setAttribute("data-wide", "");

    const rows = Object.entries(map).map(([id, path]) => {
      const input = h(doc, "input", { class: "nc-input", spellcheck: "false", "aria-label": S.pathOf(id), "data-path": id });
      input.value = path;
      input.addEventListener("change", () => {
        const next = { ...map, [id]: input.value.trim() };
        if (!next[id]) delete next[id];
        void ctx.save(next);
      });
      const rm = button(doc, "", { "data-icon": "", "data-variant": "quiet", "data-size": "sm", "aria-label": S.removeOf(id), "data-remove": id });
      rm.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
      rm.addEventListener("click", () => {
        const next = { ...map };
        delete next[id];
        void ctx.save(next);
      });
      return h(doc, "div", { class: "tset-path" }, h(doc, "code", {}, id), input, rm);
    });

    const free = SHELL_IDS.filter((id) => !(id in map));
    const extra: HTMLElement[] = [];
    if (free.length) {
      if (!free.some((id) => id === draft.id)) draft.id = free[0] as string;
      const [wrap, el] = select(
        doc,
        { "aria-label": S.newShell },
        free.map((id): [string, string] => [id, id === "auto" ? S.auto : shellName(id)]),
        draft.id,
      );
      el.addEventListener("change", () => (draft.id = el.value));
      const input = h(doc, "input", { class: "nc-input", spellcheck: "false", "aria-label": S.newPath, "data-new": "" });
      input.value = draft.path;
      input.addEventListener("input", () => (draft.path = input.value));
      const add = button(doc, S.add, { "data-size": "sm", "data-add": "" });
      add.addEventListener("click", () => {
        const path = draft.path.trim();
        if (!path) return;
        const next = { ...map, [draft.id]: path };
        void saveChecked(doc, ctx, next).then((why) => {
          if (why !== undefined) return;
          draft.path = "";
          const el2 = doc.getElementById(`set-${ctx.key}`)?.querySelector<HTMLInputElement>("[data-new]");
          if (el2) el2.value = "";
        });
      });
      extra.push(h(doc, "div", { class: "tset-path" }, wrap, input, add));
    }
    host.append(h(doc, "div", { class: "tset-list" }, ...(rows.length ? rows : [h(doc, "span", {}, S.noPaths)]), ...extra));
  };
}
