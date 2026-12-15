import type { DashboardOption, PanelConfig, PanelField } from "@kedalion/contract/dashboard";
import { ask, notify } from "../../../ui/src/core/services";
import { api } from "../api";
import { dashboardDialogsStrings as S } from "@kedalion/strings";
import { button, h } from "./modal";

export const fieldLabel = (f: PanelField): string => S.fieldLabels[f.key] ?? f.key;
export const visibleFields = (fields: readonly PanelField[]): PanelField[] => fields.filter((f) => !f.hidden);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LABELS = 20;

/** "" when the value is acceptable. */
export function validateField(f: PanelField, v: unknown): string {
  if (f.secret) return "";
  switch (f.type) {
    case "string":
    case "text": {
      const s = typeof v === "string" ? v : "";
      const max = f.maxLength ?? (f.type === "text" ? 4000 : 200);
      if (s.length > max) return S.errTooLong(max);
      if (f.format === "http-url" && s && !/^https?:\/\//i.test(s) && !s.startsWith("{{")) return S.errUrl;
      if (f.format === "regex") {
        try {
          new RegExp(s);
        } catch {
          return S.errRegex;
        }
      }
      return "";
    }
    case "number": {
      if (typeof v !== "number" || Number.isNaN(v)) return S.errNumber;
      if (f.integer && !Number.isInteger(v)) return S.errInteger;
      if (f.min !== undefined && v < f.min) return S.errMin(f.min);
      if (f.max !== undefined && v > f.max) return S.errMax(f.max);
      return "";
    }
    case "enum":
      return f.values && !f.values.some((o) => o === v) ? S.errEnum : "";
    case "list": {
      const a = Array.isArray(v) ? v : [];
      return f.values && a.some((x) => !f.values!.includes(x as string | number)) ? S.errEnum : "";
    }
    case "labels":
      return Array.isArray(v) && v.length > MAX_LABELS ? S.errLabels : "";
    case "date":
      return v === "" || v === undefined || (typeof v === "string" && DATE.test(v)) ? "" : S.errDate;
    default:
      return "";
  }
}

export interface FormCtx {
  values: PanelConfig;
  layoutId: string;
  itemId: string;
}

export interface FormRow {
  el: HTMLElement;
  field: PanelField;
  err: HTMLElement;
  /** Re-reads the picker entries; called after another field was committed. */
  reload(): void;
}

const isRef = (v: unknown): boolean => typeof v === "object" && v !== null && "$vault" in (v as object);

function initial(f: PanelField, ctx: FormCtx): unknown {
  const v = ctx.values[f.key];
  return v === undefined ? (Array.isArray(f.default) ? [...f.default] : f.default) : v;
}

export function buildRow(f: PanelField, ctx: FormCtx): FormRow {
  const id = `cf-${f.key}`;
  const wrap = h("div", "db-field", { "data-f": f.key });
  const err = h("small", "st-err", { "data-ferr": "" });
  const hint = S.fieldHints[f.key];
  let loadOptions: (() => Promise<void>) | undefined;
  let value = initial(f, ctx);
  ctx.values[f.key] = value;

  const set = (v: unknown, commit: boolean): void => {
    value = v;
    ctx.values[f.key] = v;
    err.textContent = validateField(f, v);
    if (commit) wrap.dispatchEvent(new CustomEvent("db-commit", { bubbles: true, detail: f.key }));
  };
  const label = (): HTMLLabelElement => h("label", "", { for: id }, fieldLabel(f));
  const hintEl = (): HTMLElement | undefined => (hint ? h("small", "", {}, hint) : undefined);
  const fetchOptions = async (): Promise<DashboardOption[]> => {
    try {
      // `weather-places` searches what is typed; the other sources ignore the payload.
      return await api.options(f.options!, ctx.values, { query: String(value ?? "") });
    } catch {
      return [];
    }
  };

  if (f.type === "boolean") {
    const lab = h("label", "nc-switch", { "data-end": "" });
    const span = h("span", "", {}, fieldLabel(f));
    if (hint) span.append(h("small", "", {}, hint));
    const input = h("input", "", { type: "checkbox", role: "switch", "data-cfg": f.key });
    input.checked = value === true;
    input.addEventListener("change", () => set(input.checked, true));
    lab.append(span, input);
    wrap.append(lab);
    return { el: wrap, field: f, err, reload() {} };
  }

  wrap.append(label());

  if (f.secret) {
    const row = h("div", "db-inline");
    const input = h("input", "nc-input", { id, type: "password", autocomplete: "off", "data-cfg": f.key });
    const rm = button(S.remove, { "data-secret-rm": f.key });
    const sync = (): void => {
      const has = isRef(value);
      input.placeholder = has ? S.secretStored : S.secretEmpty;
      rm.hidden = !has;
    };
    const store = async (raw: string): Promise<void> => {
      try {
        const ref = await api.layouts.secret(ctx.layoutId, ctx.itemId, f.key, raw);
        set(ref, false);
      } catch {
        notify.toast({ level: "error", text: S.saveFailed });
      }
      input.value = "";
      sync();
    };
    input.addEventListener("change", () => {
      if (input.value) void store(input.value);
    });
    rm.addEventListener("click", () => void store(""));
    sync();
    row.append(input, rm);
    wrap.append(row);
  } else if (f.type === "string" || f.type === "text") {
    const multi = f.type === "text";
    const input = multi ? h("textarea", "nc-input", { id, rows: "5", "data-cfg": f.key }) : h("input", "nc-input", { id, autocomplete: "off", "data-cfg": f.key });
    input.value = typeof value === "string" ? value : "";
    input.addEventListener("input", () => set(input.value, false));
    input.addEventListener("change", () => set(input.value, true));
    wrap.append(input);
    if (f.options) {
      if (multi) {
        const sel = h("select", "nc-input", { "data-pick": f.key });
        sel.append(h("option", "", { value: "" }, S.insert));
        sel.addEventListener("change", () => {
          if (!sel.value) return;
          input.value = sel.value;
          set(sel.value, true);
          sel.value = "";
        });
        wrap.append(sel);
        loadOptions = async () => {
          const opts = await fetchOptions();
          sel.replaceChildren(h("option", "", { value: "" }, S.insert), ...opts.map((o) => h("option", "", { value: o.value }, o.label)));
        };
      } else {
        const dl = h("datalist", "", { id: `${id}-dl` });
        input.setAttribute("list", dl.id);
        wrap.append(dl);
        loadOptions = async () => {
          const opts = await fetchOptions();
          dl.replaceChildren(...opts.map((o) => h("option", "", { value: o.value, label: o.label })));
        };
        if (f.options === "weather-places") {
          let timer: ReturnType<typeof setTimeout> | undefined;
          input.addEventListener("input", () => {
            clearTimeout(timer);
            timer = setTimeout(() => void loadOptions?.(), 300);
          });
        }
      }
    }
  } else if (f.type === "number" || f.type === "enum") {
    const isNum = f.type === "number";
    const toValue = (raw: string): unknown => {
      if (!isNum && f.values) return f.values.find((o) => String(o) === raw) ?? raw;
      return raw === "" ? Number.NaN : Number(raw);
    };
    if (f.options || f.type === "enum") {
      const sel = h("select", "nc-input", { id, "data-cfg": f.key });
      if (isNum) sel.setAttribute("data-num", "");
      const fill = (opts: readonly { value: string; label: string }[]): void => {
        const list = opts.some((o) => o.value === String(value)) ? opts : [...opts, { value: String(value ?? ""), label: String(value ?? "") }];
        sel.replaceChildren(...list.map((o) => h("option", "", { value: o.value }, o.value === "" && o.label === "" ? S.none : o.label)));
        sel.value = String(value ?? "");
      };
      fill((f.values ?? []).map((o) => ({ value: String(o), label: String(o) })));
      sel.addEventListener("change", () => set(toValue(sel.value), true));
      wrap.append(sel);
      if (f.options) {
        loadOptions = async () => {
          const opts = await fetchOptions();
          if (opts.length) fill(opts);
        };
      }
    } else {
      const input = h("input", "nc-input", { id, type: "number", "data-cfg": f.key, step: f.integer ? "1" : "any" });
      if (f.min !== undefined) input.min = String(f.min);
      if (f.max !== undefined) input.max = String(f.max);
      input.value = typeof value === "number" ? String(value) : "";
      input.addEventListener("input", () => set(toValue(input.value), false));
      input.addEventListener("change", () => set(toValue(input.value), true));
      wrap.append(input);
      const r = S.range(f.min, f.max);
      if (r) wrap.append(h("small", "", {}, r));
    }
  } else if (f.type === "date") {
    const input = h("input", "nc-input", { id, type: "date", "data-cfg": f.key });
    input.value = typeof value === "string" ? value : "";
    input.addEventListener("change", () => set(input.value, true));
    wrap.append(input);
  } else if (f.type === "folder") {
    const row = h("div", "db-inline");
    const input = h("input", "nc-input", { id, readonly: "", "data-cfg": f.key });
    const choose = button(S.choose, { "data-folder": f.key });
    const clear = button(S.clear, { "data-variant": "quiet", "data-folder-clear": f.key });
    const sync = (): void => {
      input.value = typeof value === "string" ? value : "";
      clear.hidden = !input.value;
    };
    choose.addEventListener("click", () => {
      void ask.file({ mode: "folder", purpose: S.folderPurpose, title: S.folderTitle, start: input.value || undefined }).then((p) => {
        if (p === undefined) return;
        set(p, true);
        sync();
      });
    });
    clear.addEventListener("click", () => {
      set("", true);
      sync();
    });
    sync();
    row.append(input, choose, clear);
    wrap.append(row);
  } else if (f.type === "list" && f.values) {
    const box = h("div", "db-checks");
    const current = new Set((Array.isArray(value) ? value : []).map(String));
    for (const o of f.values) {
      const lab = h("label", "nc-check");
      const cb = h("input", "", { type: "checkbox", "data-cfg-multi": f.key, value: String(o) });
      cb.checked = current.has(String(o));
      cb.addEventListener("change", () => {
        const next = f.values!.filter((x) => (x === o ? cb.checked : current.has(String(x))));
        current.clear();
        for (const x of next) current.add(String(x));
        set(next, true);
      });
      lab.append(cb, String(o));
      box.append(lab);
    }
    wrap.append(box);
  } else if (f.type === "list") {
    const input = h("textarea", "nc-input", { id, rows: "4", "data-cfg": f.key });
    input.value = (Array.isArray(value) ? value : []).join("\n");
    const read = (): string[] => input.value.split("\n").map((l) => l.trim()).filter(Boolean);
    input.addEventListener("input", () => set(read(), false));
    input.addEventListener("change", () => set(read(), true));
    wrap.append(input);
  } else if (f.type === "labels") {
    const chips = h("div", "db-chipin");
    const sel = f.options ? h("select", "nc-input", { "data-lbl-add": f.key }) : undefined;
    const typed = f.options ? undefined : h("input", "nc-input", { "data-lbl-input": f.key, placeholder: S.addLabel });
    let opts: DashboardOption[] = [];
    const items = (): string[] => (Array.isArray(value) ? (value as string[]) : []);
    const draw = (): void => {
      chips.replaceChildren(
        ...items().map((l) => {
          const chip = h("span", "nc-chip", {}, l);
          const x = h("button", "nc-btn", { type: "button", "data-size": "sm", "data-variant": "quiet", "data-icon": "", "data-lbl-del": l, "aria-label": S.removeItem(l) });
          x.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
          x.addEventListener("click", () => {
            set(items().filter((y) => y !== l), true);
            draw();
          });
          chip.append(x);
          return chip;
        }),
      );
      if (sel) {
        sel.replaceChildren(h("option", "", { value: "" }, S.addLabel), ...opts.filter((o) => !items().includes(o.value)).map((o) => h("option", "", { value: o.value }, o.label)));
        sel.disabled = items().length >= MAX_LABELS;
        chips.append(sel);
      }
    };
    const add = (v: string): void => {
      if (!v || items().includes(v) || items().length >= MAX_LABELS) return;
      set([...items(), v], true);
      draw();
    };
    sel?.addEventListener("change", () => add(sel.value));
    typed?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      add(typed.value.trim());
      typed.value = "";
    });
    draw();
    wrap.append(chips);
    if (typed) wrap.append(typed);
    if (f.options) {
      loadOptions = async () => {
        opts = await fetchOptions();
        draw();
      };
    }
  }

  const hn = hintEl();
  if (hn) wrap.append(hn);
  wrap.append(err);
  err.textContent = validateField(f, value);
  if (loadOptions) void loadOptions();
  return { el: wrap, field: f, err, reload: () => void loadOptions?.() };
}
