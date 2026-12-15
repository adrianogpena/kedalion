import type { LayoutItem, PanelConfig, PanelKind } from "../types";
import { dashboardDialogsStrings as S } from "@kedalion/strings";
import { buildRow, validateField, visibleFields, type FormRow } from "./form";
import { button, h, modal } from "./modal";

export const kindTitle = (id: string): string => S.kinds[id]?.[0] ?? id;
export const kindDesc = (id: string): string => S.kinds[id]?.[1] ?? "";

/** Schema-driven config form; resolves to the config to keep, or `undefined` on cancel. */
export function configure(item: LayoutItem, kind: PanelKind, layoutId: string, adding = false): Promise<PanelConfig | undefined> {
  return new Promise((resolve) => {
    let result: PanelConfig | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const title = item.title || kindTitle(kind.id);
    const m = modal({
      title: adding ? S.addConfigureTitle(title) : S.configureTitle(title),
      wide: true,
      onClose: () => {
        clearTimeout(timer);
        resolve(result);
      },
    });
    const fields = visibleFields(kind.fields);
    const values: PanelConfig = { ...(item.config ?? {}) };
    const ctx = { values, layoutId, itemId: item.id };
    const rows: FormRow[] = fields.map((f) => buildRow(f, ctx));

    const desc = kindDesc(kind.id);
    if (desc) m.body.append(h("p", "db-muted", {}, desc));
    const grid = h("div", "db-form-grid");
    if (rows.length) grid.append(...rows.map((r) => r.el));
    else grid.append(h("p", "", {}, S.noSettings));
    m.body.append(grid);

    m.body.addEventListener("db-commit", (e) => {
      const key = (e as CustomEvent<string>).detail;
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const r of rows) if (r.field.options && r.field.key !== key) r.reload();
      }, 200);
    });

    const cancel = button(S.cancel, { "data-act": "cancel" });
    cancel.addEventListener("click", m.close);
    const save = button(S.save, { "data-act": "save", "data-variant": "primary" });
    save.addEventListener("click", () => {
      let first: HTMLElement | undefined;
      for (const r of rows) {
        const msg = validateField(r.field, values[r.field.key]);
        r.err.textContent = msg;
        if (msg && !first) first = r.el;
      }
      if (first) {
        first.querySelector<HTMLElement>("input,select,textarea")?.focus();
        return;
      }
      result = { ...(item.config ?? {}), ...Object.fromEntries(fields.map((f) => [f.key, values[f.key]])) };
      m.close();
    });
    m.foot.append(cancel, save);
    (m.dlg.querySelector<HTMLElement>("input,select,textarea") ?? save).focus();
  });
}
