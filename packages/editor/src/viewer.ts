import { appendTokens, highlightLines } from "./highlight";

/** Text longer than this (characters) is shown without colours. */
export const VIEWER_HIGHLIGHT_LIMIT = 20_000;

export interface ViewerConfig {
  code: string;
  language?: string;
  /** 1-based line numbers to emphasise (search hits). */
  hitLines?: readonly number[];
}

export interface Viewer {
  destroy(): void;
}

/** Read-only highlighted code with emphasised hit lines. Plain text shows at once; colours follow when the language has loaded. */
export function createViewer(el: HTMLElement, config: ViewerConfig): Viewer {
  const root = document.createElement("div");
  root.className = "ed-viewer";
  root.style.fontFamily = "var(--font-mono)";
  root.style.fontSize = "var(--t-sm)";
  root.style.lineHeight = "1.55";
  root.style.whiteSpace = "pre";
  root.style.overflow = "auto";
  root.style.color = "var(--fg)";
  root.style.background = "var(--sunk)";

  const hits = new Set(config.hitLines ?? []);
  const rows = config.code.split("\n").map((text, i) => {
    const row = document.createElement("div");
    row.className = "ed-line";
    row.dataset.line = String(i + 1);
    row.style.minHeight = "1.55em";
    row.textContent = text;
    if (hits.has(i + 1)) {
      row.dataset.hit = "true";
      row.classList.add("ed-hit");
      row.style.background = "var(--mark-bg)";
      row.style.color = "var(--mark-fg)";
    }
    root.append(row);
    return row;
  });
  el.append(root);

  let live = true;
  if (config.language && config.code.length <= VIEWER_HIGHLIGHT_LIMIT) {
    void highlightLines(config.code, config.language)
      .then((lines) => {
        if (!live || !lines) return;
        lines.forEach((tokens, i) => {
          const row = rows[i];
          if (!row) return;
          row.textContent = "";
          appendTokens(row, tokens);
        });
      })
      .catch(() => undefined);
  }

  return {
    destroy() {
      live = false;
      root.remove();
    },
  };
}
