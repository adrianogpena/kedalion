import { createDiff } from "../../../packages/editor/src/diff";
import { renderMarkdown } from "../../../packages/editor/src/markdown";
import { createEditor } from "../../../packages/editor/src/index";
import { createTerminal } from "../../../packages/xterm/src/index";
import { rpc } from "../../../packages/ui/src/core/rpc";
import { ask, notify } from "../../../packages/ui/src/core/services";
import "./dev.css";

const SAMPLE_CODE = `export function greet(name: string): string {\n  return \`Hello, \${name}\`;\n}\n`;
const BEFORE = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
const AFTER = "one\ntwo\nthree changed\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n";
const MARKDOWN = [
  "# Dev page",
  "",
  "Some **Markdown** with `code` and a [link](https://example.com).",
  "",
  "```mermaid",
  "graph LR",
  "  A[Page] --> B[Server]",
  "```",
  "",
].join("\n");

function section(page: HTMLElement, title: string): HTMLElement {
  const s = document.createElement("section");
  const h = document.createElement("h2");
  h.textContent = title;
  const box = document.createElement("div");
  box.className = "dev-box";
  s.append(h, box);
  page.append(s);
  return box;
}

function button(row: HTMLElement, text: string, run: () => void): void {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "nc-btn";
  b.textContent = text;
  b.addEventListener("click", run);
  row.append(b);
}

type Opened = { session: string; ticket: string };

/** Every widget and the overlay buttons on one page; reached by `#/dev` in a dev home only. */
export function mountDevPage(root: HTMLElement): () => void {
  const page = document.createElement("div");
  page.className = "dev-page";
  root.append(page);
  const cleanups: (() => void)[] = [];

  createEditorSection(page, cleanups);
  const diffBox = section(page, "Diff");
  cleanups.push(createDiff(diffBox, { before: BEFORE, after: AFTER, mode: "inline" }).destroy);
  const mdBox = section(page, "Markdown");
  cleanups.push(
    renderMarkdown(mdBox, { text: MARKDOWN, rawUrl: (p) => p, onLink: () => {}, mermaid: true }).destroy,
  );

  const termBox = section(page, "Terminal");
  termBox.classList.add("dev-term");
  let session: string | undefined;
  const term = createTerminal(termBox, {
    view: "interactive",
    settings: {},
    async open(): Promise<Opened> {
      const res =
        session === undefined
          ? await rpc("terminal.open", { cols: 80, rows: 24 })
          : await rpc("terminal.attach", { session, view: "interactive" });
      const opened = res as Opened;
      session = opened.session;
      return opened;
    },
  });
  cleanups.push(term.destroy);

  const overlays = section(page, "Overlays");
  const row = document.createElement("div");
  row.className = "dev-row";
  overlays.append(row);
  button(row, "Toast", () => notify.toast({ level: "info", text: "A toast from the dev page." }));
  button(row, "Error toast", () => notify.toast({ level: "error", text: "An error toast." }));
  button(row, "Confirm", () => void ask.confirm({ title: "Confirm", message: "Proceed?" }));
  button(row, "File dialog", () => void ask.file({ mode: "open" }));

  return () => {
    for (const c of cleanups.splice(0)) c();
    page.remove();
  };
}

function createEditorSection(page: HTMLElement, cleanups: (() => void)[]): void {
  const box = section(page, "Editor");
  cleanups.push(createEditor(box, { value: SAMPLE_CODE, language: "typescript" }).destroy);
}
