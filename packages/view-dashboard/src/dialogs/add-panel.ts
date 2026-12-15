import type { PanelConfig, PanelKind, Preset } from "@kedalion/contract/dashboard";
import { ask, notify } from "../../../ui/src/core/services";
import { api } from "../api";
import { dashboardDialogsStrings as S } from "@kedalion/strings";
import { kindDesc, kindTitle } from "./configure";
import { button, h, modal } from "./modal";

export type AddChoice = { kind: PanelKind; presetId?: string; config?: PanelConfig };

const ORDER = ["core", "github", "jira", "calendar", "feeds", "misc", "timesheet", "daily"];
const PRESETS = "presets";

/** Catalog by category plus presets; `present` holds the kind ids already on the layout (single-instance kinds are disabled). */
export function addPanel(kinds: readonly PanelKind[], present: ReadonlySet<string> = new Set()): Promise<AddChoice | undefined> {
  return new Promise((resolve) => {
    let result: AddChoice | undefined;
    let presets: Preset[] = [];
    let renaming = "";
    const cats = ORDER.filter((c) => kinds.some((k) => k.category === c));
    for (const k of kinds) if (!cats.includes(k.category)) cats.push(k.category);
    let cat = cats[0] ?? PRESETS;
    const m = modal({ title: S.addTitle, wide: true, onClose: () => resolve(result) });
    const wrap = h("div", "db-create");
    const nav = h("nav", "", { "aria-label": S.categoriesLabel });
    const list = h("div", "db-kinds", { role: "list" });
    wrap.append(nav, list);
    m.body.append(wrap);

    const choose = (c: AddChoice): void => {
      result = c;
      m.close();
    };
    const savePresets = async (next: Preset[]): Promise<void> => {
      try {
        presets = await api.presets.save(next);
      } catch {
        notify.toast({ level: "error", text: S.presetsFailed });
      }
      draw();
    };

    function drawNav(): void {
      nav.replaceChildren(
        ...[...cats, PRESETS].map((c) => {
          const b = h("button", "nc-btn", { type: "button", "data-cat": c, "data-variant": c === cat ? "" : "quiet" }, c === PRESETS ? S.presetsCategory : (S.categories[c] ?? c));
          if (c === cat) b.setAttribute("aria-current", "true");
          if (c === PRESETS) b.append(" ", h("span", "db-faint", {}, String(presets.length)));
          b.addEventListener("click", () => {
            cat = c;
            renaming = "";
            draw();
          });
          return b;
        }),
      );
    }

    function drawKinds(): void {
      list.replaceChildren(
        ...kinds
          .filter((k) => k.category === cat)
          .map((k) => {
            const single = k.allowMultiple === false && present.has(k.id);
            const b = h("button", "db-kind", { type: "button", "data-kind": k.id });
            b.disabled = single;
            const info = h("div");
            info.append(h("b", "", {}, kindTitle(k.id)), h("small", "", {}, kindDesc(k.id)));
            info.append(h("small", "", {}, single ? S.alreadyOnLayout : S.size(k.size.w, k.size.h)));
            b.append(info);
            b.addEventListener("click", () => choose({ kind: k }));
            return b;
          }),
      );
    }

    function drawPresets(): void {
      if (!presets.length) {
        list.replaceChildren(h("p", "db-muted", {}, S.noPresets));
        return;
      }
      list.replaceChildren(
        ...presets.map((p) => {
          const kind = kinds.find((k) => k.id === p.kind);
          const row = h("div", "db-kind", { role: "listitem", "data-preset": p.id, style: "cursor:default" });
          const info = h("div", "", { style: "flex:1" });
          if (renaming === p.id) {
            const input = h("input", "nc-input", { "data-rename": p.id, "aria-label": S.presetName, maxlength: "40" });
            input.value = p.name;
            input.addEventListener("keydown", (e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                renaming = "";
                draw();
              } else if (e.key === "Enter") {
                e.preventDefault();
                const name = input.value.trim().slice(0, 40);
                renaming = "";
                if (name && name !== p.name) void savePresets(presets.map((x) => (x.id === p.id ? { ...x, name } : x)));
                else draw();
              }
            });
            info.append(input);
            queueMicrotask(() => input.focus());
          } else info.append(h("b", "", {}, p.name));
          info.append(h("small", "", {}, S.presetSize(kind ? kindTitle(kind.id) : S.unknownKind, p.w, p.h)));
          const add = button(S.addPreset, { "data-padd": p.id });
          add.disabled = !kind || (kind.allowMultiple === false && present.has(kind.id));
          add.addEventListener("click", () => {
            if (kind) choose({ kind, presetId: p.id, config: p.config ? structuredClone(p.config) : undefined });
          });
          const ren = button("", { "data-prename": p.id, "data-icon": "", "data-variant": "quiet", "data-size": "sm", title: S.renamePreset, "aria-label": S.renamePreset });
          ren.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-pencil"/></svg>';
          ren.addEventListener("click", () => {
            renaming = p.id;
            draw();
          });
          const del = button("", { "data-pdel": p.id, "data-icon": "", "data-variant": "quiet", "data-size": "sm", title: S.deletePreset, "aria-label": S.deletePreset });
          del.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-trash"/></svg>';
          del.addEventListener("click", () => {
            void ask.confirm({ title: S.deletePresetTitle(p.name), message: S.deletePresetMessage, ok: S.deletePreset, danger: true }).then((r) => {
              if (r.ok) void savePresets(presets.filter((x) => x.id !== p.id));
            });
          });
          row.append(info, add, ren, del);
          return row;
        }),
      );
    }

    function draw(): void {
      drawNav();
      if (cat === PRESETS) drawPresets();
      else drawKinds();
    }

    draw();
    void api.presets
      .get()
      .then((p) => {
        presets = p;
        draw();
      })
      .catch(() => {});
  });
}
