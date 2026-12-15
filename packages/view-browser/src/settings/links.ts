import { schema } from "../../../ui/src/core/config";
import { views } from "../../../ui/src/core/registry";
import { rpc, type RouteShape } from "../../../ui/src/core/rpc";
import { ask } from "../../../ui/src/core/services";
import type { CustomContext } from "../../../ui/src/settings/row-extras";
import { browserSettingsStrings as S } from "@kedalion/strings";
import type { BrowserSettingsDeps } from "./deps";

type Scopes = Record<string, string>;

const PRESETS = ["", "edge", "chrome", "firefox"];
const PURPOSE = "browser-exe";

const asScopes = (v: unknown): Scopes => (typeof v === "object" && v !== null ? (v as Scopes) : {});
const own = (map: Scopes, key: string): string | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

/** The shipped `links.scopes` map, from the schema. */
function shippedScopes(): Scopes {
  for (const g of schema.get().groups) for (const f of g.fields) if (f.key === "links.scopes") return asScopes(f.default);
  return {};
}

/** Key order does not matter: a saved map may list the same scopes in another order. */
export function sameScopes(a: unknown, b: unknown): boolean {
  const x = asScopes(a);
  const y = asScopes(b);
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => own(y, k) === x[k]);
}

function select(options: [string, string][], value: string, label: string): { wrap: HTMLElement; input: HTMLSelectElement } {
  const wrap = document.createElement("span");
  wrap.className = "nc-input-wrap";
  wrap.setAttribute("data-end", "");
  const input = document.createElement("select");
  input.className = "nc-input";
  input.setAttribute("aria-label", label);
  for (const [v, text] of options) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = text;
    input.append(o);
  }
  input.value = value;
  wrap.append(input);
  wrap.insertAdjacentHTML("beforeend", '<svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg>');
  return { wrap, input };
}

/** One select per view (not Browser) and per Dashboard panel kind; every save sends the full map. */
export function scopesControl(deps: BrowserSettingsDeps) {
  return (host: HTMLElement, ctx: CustomContext): void => {
    host.closest(".nc-setrow")?.setAttribute("data-wide", "");
    const scopes = asScopes(ctx.value);
    const shipped = shippedScopes();
    const lines = [
      ...views
        .get()
        .filter((v) => v.id !== "browser")
        .map((v) => ({ scope: `view:${v.id}`, label: v.title })),
      ...(deps.panelKinds?.() ?? []).map((k) => ({ scope: `panel:${k.id}`, label: k.title })),
    ];
    const save = (scope: string, target: string | undefined): void => {
      const next = { ...scopes };
      if (target) next[scope] = target;
      else delete next[scope];
      void ctx.save(next);
    };
    const list = document.createElement("div");
    list.className = "br-set-scopes";
    for (const { scope, label } of lines) {
      const current = own(scopes, scope);
      const fallback = own(shipped, scope);
      const modified = current !== fallback;
      const line = document.createElement("div");
      line.className = "br-set-scope";
      line.dataset.scope = scope;
      const name = document.createElement("span");
      name.textContent = label;
      if (modified) {
        const badge = document.createElement("span");
        badge.className = "nc-badge";
        badge.dataset.variant = "quiet";
        badge.textContent = S.scopeModified;
        name.append(" ", badge);
      }
      const { wrap, input } = select(
        [
          ["", S.scopeSame],
          ["internal", S.scopeInternal],
          ["external", S.scopeExternal],
        ],
        current ?? "",
        label,
      );
      input.dataset.k = `${ctx.key}:${scope}`;
      input.addEventListener("change", () => save(scope, input.value || undefined));
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "nc-btn";
      reset.setAttribute("data-icon", "");
      reset.dataset.variant = "quiet";
      reset.title = S.scopeReset;
      reset.setAttribute("aria-label", S.scopeResetNamed(label));
      reset.disabled = !modified;
      reset.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-undo"/></svg>';
      reset.addEventListener("click", () => save(scope, fallback));
      line.append(name, wrap, reset);
      list.append(line);
    }
    host.replaceChildren(list);
  };
}

/** Under the path field when the saved program is not there (spec app.md, link routing: the system default is used). */
async function warnMissing(host: HTMLElement, box: HTMLElement, path: string): Promise<void> {
  let found: { exists: boolean; kind?: string };
  try {
    found = (await rpc<RouteShape>("dialog.stat", { path })) as typeof found;
  } catch {
    return;
  }
  // A redraw replaces the box; the macOS `.app` bundle is a folder.
  if (box.parentElement !== host || (found.exists && (found.kind !== "dir" || path.endsWith(".app")))) return;
  const warn = document.createElement("span");
  warn.className = "nc-badge nc-tone-warn";
  warn.setAttribute("role", "status");
  warn.textContent = S.programNotFound;
  host.append(warn);
}

/** `general.browser`: a preset or a custom program path (typed or picked). */
export function systemBrowserControl() {
  let choosingCustom = false;
  return (host: HTMLElement, ctx: CustomContext): void => {
    // The schema lists the `general` group before `links`; this section belongs after the link rows.
    const section = host.closest("section.nc-setrows");
    section?.parentElement?.append(section);

    const value = typeof ctx.value === "string" ? ctx.value : "";
    const draw = (): void => {
      const custom = choosingCustom || !PRESETS.includes(value);
      const { wrap, input } = select(
        [
          ["", S.systemDefault],
          ["edge", S.edge],
          ["chrome", S.chrome],
          ["firefox", S.firefox],
          ["custom", S.custom],
        ],
        custom ? "custom" : value,
        S.groups.system,
      );
      input.id = `in-${ctx.key}`;
      input.dataset.k = `${ctx.key}:choice`;
      input.addEventListener("change", () => {
        choosingCustom = input.value === "custom";
        if (choosingCustom) draw();
        else void ctx.save(input.value);
      });
      const box = document.createElement("div");
      box.className = "br-set-program";
      box.append(wrap);
      if (custom) {
        const stored = PRESETS.includes(value) ? "" : value;
        const path = document.createElement("input");
        path.type = "text";
        path.className = "nc-input";
        path.value = stored;
        path.placeholder = S.placeholders.program;
        path.spellcheck = false;
        path.setAttribute("aria-label", S.programLabel);
        path.dataset.k = `${ctx.key}:path`;
        path.addEventListener("change", () => {
          const v = path.value.trim();
          if (v === "") path.value = stored;
          else void ctx.save(v);
        });
        path.addEventListener("keydown", (e) => {
          if (e.key !== "Escape" || path.value === stored) return;
          e.preventDefault();
          e.stopPropagation();
          path.value = stored;
        });
        const browse = document.createElement("button");
        browse.type = "button";
        browse.className = "nc-btn";
        browse.dataset.browse = "";
        browse.textContent = S.browse;
        browse.addEventListener("click", () => {
          void ask.file({ mode: "open", purpose: PURPOSE, title: S.browseTitle, start: stored || undefined }).then((p) => {
            if (p) void ctx.save(p);
          });
        });
        box.append(path, browse);
      }
      host.replaceChildren(box);
      if (!PRESETS.includes(value)) void warnMissing(host, box, value);
    };
    draw();
  };
}
