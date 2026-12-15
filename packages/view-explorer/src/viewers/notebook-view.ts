/** A Jupyter notebook (explorer.md L226): markdown cells rendered, code cells highlighted with `[n]`, and their outputs. */
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { highlightInto } from "../../../editor/src/highlight";
import { renderMarkdown } from "../../../editor/src/markdown";
import { type NotebookCell, type NotebookOutput, parseNotebook } from "../model/notebook";
import { explorerNotebookStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

function output(doc: Document, out: NotebookOutput): HTMLElement {
  const pre = doc.createElement("pre");
  if (out.kind === "image") {
    const img = doc.createElement("img");
    img.src = `data:${out.mime};base64,${out.data}`;
    img.alt = S.outputImage;
    pre.append(img);
    return pre;
  }
  if (out.kind === "error") pre.dataset.err = "";
  pre.textContent = out.text;
  return pre;
}

export const notebookViewer: Viewer = async (ctx) => {
  const notebook = parseNotebook(ctx.text ?? "");
  if ("error" in notebook) {
    const truncated = ctx.state.buffers.of(ctx.tabId)?.meta?.get()?.truncated;
    const message = truncated ? S.truncated : notebook.error === "cells" ? S.noCells : S.invalid(notebook.error);
    render(ctx.host, html`<div class="ex-banners">${bannerHtml({ key: "notebook", tone: "warn", title: "", text: message })}</div>`);
    return;
  }

  const doc = ctx.host.ownerDocument;
  const cleanups: (() => void)[] = [];
  const scroll = doc.createElement("div");
  scroll.className = "ex-scroll";
  scroll.tabIndex = 0;
  const list = doc.createElement("div");
  list.className = "nc-fv-nb";
  scroll.append(list);

  const draw = (cell: NotebookCell): HTMLElement => {
    const row = doc.createElement("div");
    row.className = "nc-fv-cell";
    const prompt = doc.createElement("b");
    const body = doc.createElement("div");
    row.append(prompt, body);
    if (cell.kind === "markdown") {
      // No project images or file links: a cell only opens web links.
      const view = renderMarkdown(body, {
        text: cell.source,
        rawUrl: (path) => path,
        onLink: () => {},
        mermaid: false,
      });
      cleanups.push(() => view.destroy());
      return row;
    }
    const pre = doc.createElement("pre");
    body.append(pre);
    if (cell.kind === "raw") pre.textContent = cell.source;
    else {
      prompt.textContent = `[${cell.count ?? " "}]`;
      cleanups.push(highlightInto(pre, cell.source, notebook.language));
    }
    for (const out of cell.outputs) body.append(output(doc, out));
    return row;
  };

  list.append(...notebook.cells.map(draw));
  ctx.host.append(scroll);

  return {
    focus: () => scroll.focus(),
    destroy: () => {
      for (const cleanup of cleanups) cleanup();
    },
  };
};
