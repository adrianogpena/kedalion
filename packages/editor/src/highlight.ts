import { highlightCode } from "@lezer/highlight";
import { loadLanguage, preloadFences, resolveLanguage } from "./languages";
import { classHighlighter, tokenStyle } from "./theme";

export interface Token {
  text: string;
  /** The `classHighlighter` class list; empty for plain text. */
  classes: string;
}

/** Highlighted lines of a text; null when the language has no highlighting. */
export async function highlightLines(code: string, language: string | undefined): Promise<Token[][] | null> {
  const id = resolveLanguage(language);
  if (!id) return null;
  const support = await loadLanguage(id);
  if (id === "markdown") await preloadFences(code);
  const tree = support.language.parser.parse(code);
  const lines: Token[][] = [[]];
  highlightCode(
    code,
    tree,
    classHighlighter,
    (text, classes) => {
      if (text) lines[lines.length - 1]?.push({ text, classes });
    },
    () => lines.push([]),
  );
  return lines;
}

/** Applies the colour of a token class to an element through CSSOM, which a strict CSP allows. */
export function styleToken(el: HTMLElement, classes: string): void {
  const s = tokenStyle(classes);
  if (!s) return;
  el.style.color = s.color;
  if (s.italic) el.style.fontStyle = "italic";
  if (s.bold) el.style.fontWeight = "var(--w-strong)";
}

/** Appends one line of tokens to `parent` as text and coloured spans. */
export function appendTokens(parent: HTMLElement, tokens: readonly Token[]): void {
  for (const t of tokens) {
    if (!t.classes) {
      parent.append(document.createTextNode(t.text));
      continue;
    }
    const span = document.createElement("span");
    span.textContent = t.text;
    styleToken(span, t.classes);
    parent.append(span);
  }
}

/** Highlighted text of a code block into `el` (`white-space: pre` rows); plain text when the language is unknown. Returns a cancel function. */
export function highlightInto(el: HTMLElement, code: string, language: string | undefined): () => void {
  let live = true;
  el.textContent = code;
  void highlightLines(code, language)
    .then((lines) => {
      if (!live || !lines) return;
      el.textContent = "";
      lines.forEach((tokens, i) => {
        if (i > 0) el.append(document.createTextNode("\n"));
        appendTokens(el, tokens);
      });
    })
    .catch(() => undefined);
  return () => {
    live = false;
  };
}
