/** A font file: the alphabet and an editable sample text at several sizes. */
import { html, render } from "@kedalion/nocturne/escaping.js";
import { explorerViewerStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

export const FONT_SIZES = [12, 16, 24, 36, 56];
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789 !?&@#$%(){}[]";

let counter = 0;

export const fontViewer: Viewer = async (ctx) => {
  const data = await (await ctx.raw()).arrayBuffer();
  const family = `kedalion-preview-${++counter}`;
  let face: FontFace;
  try {
    face = await new FontFace(family, data).load();
  } catch {
    throw new Error(S.fontError);
  }
  if (ctx.signal.aborted) return;
  const fonts = ctx.host.ownerDocument.fonts;
  fonts.add(face);
  render(
    ctx.host,
    html`<div class="ex-strip"><input class="nc-input ex-font-input" value="${S.fontDefault}" aria-label="${S.fontSample}" placeholder="${S.fontSample}"></div><div class="ex-scroll nc-fv-font"><pre>${ALPHABET}</pre>${FONT_SIZES.map(
      (px) => html`<p data-px="${px}"><small class="ex-dim">${px}</small> <span>${S.fontDefault}</span></p>`,
    )}</div>`,
  );
  const sample = ctx.host.querySelector<HTMLElement>(".nc-fv-font")!;
  sample.style.setProperty("--fv-font", `"${family}", sans-serif`);
  for (const line of sample.querySelectorAll<HTMLElement>("p[data-px]")) line.style.fontSize = `${line.dataset.px}px`;
  const input = ctx.host.querySelector("input")!;
  input.addEventListener("input", () => {
    for (const span of sample.querySelectorAll("p > span")) span.textContent = input.value;
  });
  return {
    focus: () => input.focus(),
    destroy: () => void fonts.delete(face),
  };
};
