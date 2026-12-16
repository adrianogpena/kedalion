import type { CustomContext } from "../../../ui/src/settings/row-extras";
import { curlClient } from "../curl/client";
import { explorerSettingsStrings as S } from "@kedalion/strings";

export interface ExplorerSettingsDeps {
  /** Environments for the `explorer.curlEnvironment` picker; default `data.environments.list`. */
  environments?: () => Promise<{ id: string; name: string }[]>;
}

/** A width in characters is stored as a number, the other forms as a string; the server validates. */
export function parseReadingWidth(text: string): string | number {
  const t = text.trim();
  return /^\d+$/.test(t) ? Number(t) : t;
}

export function readingWidthControl(host: HTMLElement, ctx: CustomContext): void {
  const doc = host.ownerDocument;
  const input = doc.createElement("input");
  input.className = "nc-input";
  input.type = "text";
  input.id = `in-${ctx.key}`;
  input.spellcheck = false;
  input.setAttribute("aria-label", S.desc.readingWidth);
  const stored = String(ctx.value ?? "");
  input.value = stored;
  let sent = stored;
  const commit = async (): Promise<void> => {
    if (input.value === sent) return;
    sent = input.value;
    await ctx.save(parseReadingWidth(sent));
  };
  input.addEventListener("change", () => void commit());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      // The save redraws the page: give the new field the focus.
      void commit().then(() => doc.getElementById(input.id)?.focus());
    } else if (e.key === "Escape" && input.value !== stored) {
      e.preventDefault();
      e.stopPropagation();
      input.value = stored;
    }
  });
  host.append(input);
}

export function environmentControl(deps: ExplorerSettingsDeps) {
  const list = deps.environments ?? (() => curlClient.environments());
  let known: { id: string; name: string }[] = [];
  return (host: HTMLElement, ctx: CustomContext): (() => void) => {
    let dead = false;
    const doc = host.ownerDocument;
    const wrap = doc.createElement("span");
    wrap.className = "nc-input-wrap";
    wrap.setAttribute("data-end", "");
    const select = doc.createElement("select");
    select.className = "nc-input";
    select.id = `in-${ctx.key}`;
    wrap.append(select);
    wrap.insertAdjacentHTML("beforeend", '<svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg>');
    const value = String(ctx.value ?? "");
    const fill = (): void => {
      const options: [string, string][] = [["", S.noEnvironment], ...known.map((e): [string, string] => [e.id, e.name])];
      if (value && !known.some((e) => e.id === value)) options.push([value, S.missingEnvironment(value)]);
      select.replaceChildren(
        ...options.map(([v, text]) => {
          const o = doc.createElement("option");
          o.value = v;
          o.textContent = text;
          return o;
        }),
      );
      select.value = value;
    };
    fill();
    select.addEventListener("change", () => void ctx.save(select.value));
    host.append(wrap);
    void list().then(
      (next) => {
        known = next;
        if (!dead) fill();
      },
      () => {},
    );
    return () => {
      dead = true;
    };
  };
}
