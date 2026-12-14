/** The front matter kept aside from the editor, and what counts as a user edit (the round-trip rules). */
import { frontmatter } from "../../../../editor/src/markdown/frontmatter";

export interface SplitMarkdown {
  /** The `---` block exactly as in the text, fences and line break included; "" when there is none. */
  front: string;
  body: string;
}

export function splitFrontmatter(md: string): SplitMarkdown {
  const found = frontmatter(md);
  return found ? { front: md.slice(0, found.length), body: md.slice(found.length) } : { front: "", body: md };
}

/** Marks a transaction the editor made itself (value sync). */
export const EXTERNAL_META = "kedalion.richExternal";

interface TransactionLike {
  docChanged: boolean;
  getMeta(key: string): unknown;
}

/** A document change that is neither a value sync nor kept out of history (Milkdown's mount fix-ups). */
export const isUserEdit = (trs: readonly TransactionLike[]): boolean =>
  trs.some((tr) => tr.docChanged && !tr.getMeta(EXTERNAL_META) && tr.getMeta("addToHistory") !== false);

/** The original bytes while the document equals the one parsed from them, else front matter + serialized body. */
export const richValue = (original: string, front: string, unchanged: boolean, serialize: () => string): string =>
  unchanged ? original : front + serialize();
