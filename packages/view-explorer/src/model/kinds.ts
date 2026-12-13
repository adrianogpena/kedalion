/** File kind and language by name (explorer.md L214-219). Files of g11: model/{kinds,table,env,notebook,har,save-text}.ts. */
import { notImplemented } from "../skeleton";

export type FileKind =
  | "log" | "env" | "table" | "notebook" | "har" | "audio" | "video" | "font" | "hex" | "sqlite" | "image" | "svg" | "pdf" | "archive"
  | "markdown" | "json" | "html" | "code" | "text";
export interface Association {
  pattern: string;
  as: string;
}
export function kindOf(_name: string, _associations?: readonly Association[]): FileKind {
  return notImplemented("g11");
}
/** A language id of `@kedalion/editor`; `text` lets an unknown name use the shebang or modeline. */
export function languageFor(_name: string, _associations?: readonly Association[], _text?: string): string | undefined {
  return notImplemented("g11");
}
