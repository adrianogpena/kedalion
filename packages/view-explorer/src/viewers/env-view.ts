/** A `.env` draft as variables whose values stay masked until revealed (explorer.md, Viewers). */
import { html, render } from "@kedalion/nocturne/escaping.js";
import { ENV_MASK, parseEnv } from "../model/env";
import { explorerPreviewStrings as previewStrings } from "@kedalion/strings";
import type { Viewer } from "./frame";

const S = previewStrings.env;

export const envViewer: Viewer = async (ctx) => {
  const lines = parseEnv(ctx.text ?? "").filter((l) => l.raw.trim() !== "");
  const keys = lines.flatMap((l, i) => (l.key === null ? [] : [i]));
  if (!lines.length) {
    render(ctx.host, html`<p class="ex-table-empty">${S.empty}</p>`);
    return;
  }
  render(
    ctx.host,
    html`<div class="ex-strip"><button type="button" class="nc-btn" data-size="sm" data-act="all"></button><span class="ex-table-sum">${S.note}</span></div><div class="ex-scroll" tabindex="0"><div class="nc-fv-env">${lines.map(
      (l, i) =>
        l.key === null
          ? html`<div class="c">${l.raw}</div>`
          : html`<span>${l.key}</span><code data-value="${i}"></code><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-icon data-line="${i}"><svg class="nc-icon" aria-hidden="true"><use/></svg></button>`,
    )}</div></div>`,
  );
  const all = ctx.host.querySelector<HTMLButtonElement>("button[data-act=all]")!;
  const shown = new Set<number>();
  const allShown = () => keys.length > 0 && keys.every((i) => shown.has(i));

  /** A masked value is not in the document at all. */
  function draw(): void {
    for (const i of keys) {
      const { key, value } = lines[i]!;
      const open = shown.has(i);
      const cell = ctx.host.querySelector<HTMLElement>(`code[data-value="${i}"]`)!;
      cell.textContent = open ? value : value ? ENV_MASK : "";
      cell.toggleAttribute("data-masked", !open);
      const button = ctx.host.querySelector<HTMLElement>(`button[data-line="${i}"]`)!;
      const label = open ? S.hide(key!) : S.reveal(key!);
      button.setAttribute("aria-label", label);
      button.title = label;
      button.querySelector("use")!.setAttribute("href", open ? "#i-eye-off" : "#i-eye");
    }
    all.textContent = allShown() ? S.hideAll : S.revealAll;
    all.disabled = !keys.length;
  }

  ctx.host.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("button");
    if (!button) return;
    if (button === all) {
      if (allShown()) shown.clear();
      else for (const i of keys) shown.add(i);
    } else {
      const i = Number(button.dataset.line);
      if (!shown.delete(i)) shown.add(i);
    }
    draw();
  });
  draw();
  return { focus: () => all.focus(), destroy() {} };
};
