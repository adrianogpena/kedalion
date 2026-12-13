/** A Jupyter notebook as cells and outputs (explorer.md L226). */
import type { ParseError } from "./table";

export type NotebookOutput =
  | { kind: "error"; text: string }
  | { kind: "stream"; text: string }
  | { kind: "text"; text: string }
  /** `data` is base64 without white space. */
  | { kind: "image"; mime: string; data: string };
export interface NotebookCell {
  kind: "markdown" | "code" | "raw";
  source: string;
  /** The `[n]` of a code cell that ran. */
  count: number | null;
  outputs: NotebookOutput[];
}
export interface Notebook {
  language: string;
  cells: NotebookCell[];
}

type Json = Record<string, unknown>;

const object = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const join = (v: unknown): string => (Array.isArray(v) ? v.join("") : typeof v === "string" ? v : "");
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (text: string) => text.replace(ANSI, "");
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif"];

function output(raw: unknown): NotebookOutput | null {
  const o = object(raw);
  if (o.output_type === "error") {
    const trace = Array.isArray(o.traceback) ? plain(o.traceback.join("\n")) : "";
    return { kind: "error", text: trace || plain(`${String(o.ename ?? "")}: ${String(o.evalue ?? "")}`) };
  }
  if (o.output_type === "stream") return { kind: "stream", text: plain(join(o.text)) };
  const data = object(o.data);
  const mime = IMAGE_TYPES.find((type) => data[type]);
  if (mime) return { kind: "image", mime, data: join(data[mime]).replace(/\s/g, "") };
  return data["text/plain"] ? { kind: "text", text: plain(join(data["text/plain"])) } : null;
}

/** `{error}` holds the parser's message, or `cells` when there is no cell list. */
export function parseNotebook(text: string): Notebook | ParseError {
  try {
    const root = object(JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text));
    if (!Array.isArray(root.cells)) return { error: "cells" };
    const language = object(object(root.metadata).language_info).name;
    const cells = root.cells.map((raw): NotebookCell => {
      const cell = object(raw);
      const kind = cell.cell_type === "markdown" || cell.cell_type === "code" ? cell.cell_type : "raw";
      const outputs = kind === "code" && Array.isArray(cell.outputs) ? cell.outputs.map(output).filter((o) => o !== null) : [];
      const count = kind === "code" && typeof cell.execution_count === "number" ? cell.execution_count : null;
      return { kind, source: join(cell.source), count, outputs };
    });
    return { language: typeof language === "string" && language ? language : "python", cells };
  } catch (err) {
    return { error: (err as Error).message };
  }
}
