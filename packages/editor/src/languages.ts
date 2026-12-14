import { type Language, LanguageDescription, LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";
import { parseMixed } from "@lezer/common";
import type { Parser } from "@lezer/common";

export const LANGUAGE_IDS = [
  "typescript",
  "javascript",
  "rust",
  "go",
  "c",
  "cpp",
  "csharp",
  "kotlin",
  "python",
  "shell",
  "yaml",
  "toml",
  "properties",
  "json",
  "css",
  "xml",
  "html",
  "sql",
  "diff",
  "http",
  "curl",
  "log",
  "gitignore",
  "dockerfile",
  "markdown",
] as const;

export type LanguageId = (typeof LANGUAGE_IDS)[number];

export interface LanguageInfo {
  id: LanguageId;
  label: string;
  extensions: string[];
  aliases: string[];
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { id: "typescript", label: "TypeScript", extensions: ["ts", "mts", "cts", "tsx"], aliases: ["ts", "tsx"] },
  { id: "javascript", label: "JavaScript", extensions: ["js", "mjs", "cjs", "jsx"], aliases: ["js", "jsx", "node", "mjs", "cjs"] },
  { id: "rust", label: "Rust", extensions: ["rs"], aliases: ["rs"] },
  { id: "go", label: "Go", extensions: ["go"], aliases: ["golang"] },
  { id: "c", label: "C", extensions: ["c", "h"], aliases: ["h"] },
  { id: "cpp", label: "C++", extensions: ["cpp", "cc", "cxx", "hpp", "hh"], aliases: ["c++", "cc", "cxx", "hpp"] },
  { id: "csharp", label: "C#", extensions: ["cs", "csx"], aliases: ["c#", "cs", "dotnet"] },
  { id: "kotlin", label: "Kotlin", extensions: ["kt", "kts"], aliases: ["kt", "kts"] },
  { id: "python", label: "Python", extensions: ["py", "pyw"], aliases: ["py", "python3"] },
  { id: "shell", label: "Shell", extensions: ["sh", "bash", "zsh", "ksh", "envrc"], aliases: ["sh", "bash", "zsh", "ksh", "fish", "console", "shellscript", "shell-session"] },
  { id: "yaml", label: "YAML", extensions: ["yaml", "yml"], aliases: ["yml"] },
  { id: "toml", label: "TOML", extensions: ["toml"], aliases: [] },
  { id: "properties", label: "Properties", extensions: ["properties", "ini", "cfg", "conf", "env", "tfvars"], aliases: ["ini", "env", "conf", "cfg", "dotenv"] },
  { id: "json", label: "JSON", extensions: ["json", "jsonc", "json5", "har", "webmanifest"], aliases: ["jsonc", "json5"] },
  { id: "css", label: "CSS", extensions: ["css"], aliases: [] },
  { id: "xml", label: "XML", extensions: ["xml", "xsd", "xsl", "xslt", "wsdl", "pom", "plist", "csproj", "fxml", "svg"], aliases: ["svg", "xsd", "xsl", "plist"] },
  { id: "html", label: "HTML", extensions: ["html", "htm", "xhtml"], aliases: ["htm", "xhtml"] },
  { id: "sql", label: "SQL", extensions: ["sql", "pls", "pkb", "pks", "pgsql", "mssql", "tsql"], aliases: ["pgsql", "plsql", "tsql", "mysql", "postgres", "postgresql", "sqlite"] },
  { id: "diff", label: "Diff", extensions: ["diff", "patch"], aliases: ["patch"] },
  { id: "http", label: "HTTP", extensions: ["http", "rest"], aliases: ["https"] },
  { id: "curl", label: "curl", extensions: ["curl"], aliases: [] },
  { id: "log", label: "Log", extensions: ["log"], aliases: ["logs"] },
  { id: "gitignore", label: "gitignore", extensions: ["gitignore", "dockerignore", "npmignore"], aliases: ["ignore"] },
  { id: "dockerfile", label: "Dockerfile", extensions: ["dockerfile"], aliases: ["docker"] },
  { id: "markdown", label: "Markdown", extensions: ["md", "markdown", "mdx"], aliases: ["md", "mdx"] },
];

const BY_ID = new Map<string, LanguageInfo>(LANGUAGES.map((l) => [l.id, l]));
const BY_NAME = new Map<string, LanguageId>();
for (const l of LANGUAGES) {
  BY_NAME.set(l.id, l.id);
  for (const a of l.aliases) if (!BY_NAME.has(a)) BY_NAME.set(a, l.id);
}
const BY_EXT = new Map<string, LanguageId>();
for (const l of LANGUAGES) for (const e of l.extensions) if (!BY_EXT.has(e)) BY_EXT.set(e, l.id);

const BY_FILE: Record<string, LanguageId> = {
  ".bashrc": "shell",
  ".bash_profile": "shell",
  ".bash_aliases": "shell",
  ".profile": "shell",
  ".zshrc": "shell",
  ".zprofile": "shell",
  ".zshenv": "shell",
  pkgbuild: "shell",
  ".editorconfig": "properties",
  ".gitconfig": "properties",
  ".gitattributes": "properties",
  pipfile: "toml",
  "cargo.lock": "toml",
  "poetry.lock": "toml",
  ".gitignore": "gitignore",
  ".dockerignore": "gitignore",
  ".npmignore": "gitignore",
};

export const languageLabel = (id: LanguageId): string => BY_ID.get(id)?.label ?? id;

/** A language id, alias (fence word, mode name) or a leading-dot extension to a language id; undefined when it has no highlighting. */
export function resolveLanguage(name: string | undefined): LanguageId | undefined {
  if (!name) return undefined;
  const key = name.trim().toLowerCase().replace(/^\./, "");
  return BY_NAME.get(key);
}

/** The language of a file name or path, by name then extension; undefined means plain text. */
export function languageOfFile(name: string): LanguageId | undefined {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1).toLowerCase();
  const byName = Object.hasOwn(BY_FILE, base) ? BY_FILE[base] : undefined;
  if (byName) return byName;
  if (base.startsWith("dockerfile")) return "dockerfile";
  if (base === ".env" || base.startsWith(".env.")) return "properties";
  const dot = base.lastIndexOf(".");
  return dot < 0 ? undefined : BY_EXT.get(base.slice(dot + 1));
}

/** The editor language for a file: by name, else the shebang or Emacs modeline of the first lines. */
export function languageOfContent(name: string, text: string | undefined): LanguageId | undefined {
  const byName = languageOfFile(name);
  if (byName || !text) return byName;
  const [first = "", second = ""] = text.slice(0, 512).split(/\r?\n/);
  const shebang = /^#!\s*(\S+)(?:\s+(.*))?$/.exec(first);
  if (shebang) {
    const base = (p: string) => p.slice(p.lastIndexOf("/") + 1).toLowerCase();
    let interpreter = base(shebang[1] ?? "");
    if (interpreter === "env") {
      const arg = (shebang[2] ?? "").split(/\s+/).find((a) => a && !a.startsWith("-") && !a.includes("="));
      interpreter = arg ? base(arg) : "";
    }
    interpreter = interpreter.replace(/[\d.]+$/, "");
    if (interpreter === "node" || interpreter === "nodejs") return "javascript";
    if (interpreter === "deno" || interpreter === "bun" || interpreter === "tsx" || interpreter === "ts-node") return "typescript";
    return resolveLanguage(interpreter);
  }
  for (const line of [first, second]) {
    const m = /-\*-\s*(.*?)\s*-\*-/.exec(line);
    if (!m) continue;
    const mode = /(?:^|;)\s*mode\s*:\s*([^;\s]+)/i.exec(m[1] ?? "")?.[1] ?? (/^[\w+#-]+$/.test(m[1] ?? "") ? m[1] : undefined);
    const id = resolveLanguage(mode);
    if (id) return id;
  }
  return undefined;
}

// A legacy stream mode's state is opaque to us.
// biome-ignore lint/suspicious/noExplicitAny: legacy modes carry their own state type
type Mode = StreamParser<any>;

const stream = (mode: Mode): LanguageSupport => new LanguageSupport(StreamLanguage.define(mode));

const logMode: Mode = {
  token(s) {
    if (s.eatSpace()) return null;
    if (s.match(/^\d{4}-\d\d-\d\d[T ][\d:.,]+(?:Z|[+-]\d\d:?\d\d)?/) || s.match(/^\d\d:\d\d:\d\d(?:[.,]\d+)?/)) return "comment";
    if (s.match(/^(?:ERROR|FATAL|SEVERE|CRITICAL|Exception)\b/)) return "invalid";
    if (s.match(/^(?:WARN|WARNING)\b/)) return "keyword";
    if (s.match(/^(?:INFO|NOTICE)\b/)) return "atom";
    if (s.match(/^(?:DEBUG|TRACE)\b/)) return "comment";
    if (s.match(/^\[[^\]\n]*\]/)) return "string";
    if (s.match(/^\d+(?:\.\d+)?/)) return "number";
    s.next();
    return null;
  },
};

const gitignoreMode: Mode = {
  startState: () => null,
  token(s) {
    if (s.sol() && s.peek() === "#") {
      s.skipToEnd();
      return "comment";
    }
    if (s.sol() && s.eat("!")) return "keyword";
    if (s.match(/^\*\*|^[*?]|^\[[^\]]*\]/)) return "operator";
    if (s.eat("/")) return "punctuation";
    s.next();
    return null;
  },
};

type Seg = { mode: Mode; state: unknown };
interface HtmlState {
  html: unknown;
  inner: Seg | null;
  pending: "style" | "script" | null;
  prev: string;
}

const copy = (mode: Mode, state: unknown): unknown => (mode.copyState ? mode.copyState(state) : state && typeof state === "object" ? { ...state } : state);

/** HTML whose `<style>` content is CSS and `<script>` content is JavaScript. */
function htmlMixed(html: Mode, css: Mode, js: Mode): Mode {
  return {
    name: "html",
    startState: (indentUnit): HtmlState => ({ html: html.startState ? html.startState(indentUnit) : null, inner: null, pending: null, prev: "" }),
    copyState: (s: HtmlState): HtmlState => ({ html: copy(html, s.html), inner: s.inner ? { mode: s.inner.mode, state: copy(s.inner.mode, s.inner.state) } : null, pending: s.pending, prev: s.prev }),
    token(stream, s: HtmlState) {
      if (s.inner) {
        if (stream.match(/^(?=<\/(?:style|script)\s*>)/i, false)) {
          s.inner = null;
        } else {
          const start = stream.pos;
          const style = s.inner.mode.token(stream, s.inner.state);
          if (stream.pos === start) stream.next();
          return style;
        }
      }
      const style = html.token(stream, s.html);
      const text = stream.current();
      const tagName = typeof style === "string" && style.includes("tag") && s.prev === "<" ? text.toLowerCase() : "";
      if (tagName === "style" || tagName === "script") s.pending = tagName;
      else if (text === "/>") s.pending = null;
      else if (text === ">" && s.pending) {
        const mode = s.pending === "style" ? css : js;
        s.inner = { mode, state: mode.startState ? mode.startState(0) : null };
        s.pending = null;
      }
      if (text.trim()) s.prev = text;
      return style;
    },
    blankLine: (s: HtmlState, indentUnit) => {
      if (s.inner?.mode.blankLine) s.inner.mode.blankLine(s.inner.state, indentUnit);
      else if (html.blankLine) html.blankLine(s.html, indentUnit);
    },
    languageData: html.languageData,
  };
}

function frontmatterWrap(yaml: Parser) {
  return parseMixed((node, input) => {
    if (!node.type.isTop) return null;
    const head = input.read(0, Math.min(input.length, 20000));
    const m = /^---[ \t]*\r?\n([\s\S]*?\r?\n)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(head);
    if (!m) return null;
    const from = head.indexOf("\n") + 1;
    return { parser: yaml, overlay: [{ from, to: from + (m[1] ?? "").length }] };
  });
}

const descriptions = new Map<LanguageId, LanguageDescription>();
/** The lazy description of a language, as a Markdown fence resolves it. */
export function languageDescription(id: LanguageId): LanguageDescription {
  let d = descriptions.get(id);
  if (!d) {
    d = LanguageDescription.of({ name: id, load: () => loadLanguage(id) });
    descriptions.set(id, d);
  }
  return d;
}

/** A fence info string (`ts`, `rust {1,3}`) to a lazy description; null for an unknown word. */
export function fenceLanguage(info: string): LanguageDescription | null {
  const id = resolveLanguage(info.trim().split(/[\s{]/)[0]);
  return id ? languageDescription(id) : null;
}

const loaders: Record<LanguageId, () => Promise<LanguageSupport>> = {
  typescript: async () => stream((await import("@codemirror/legacy-modes/mode/javascript")).typescript),
  javascript: async () => stream((await import("@codemirror/legacy-modes/mode/javascript")).javascript),
  rust: async () => stream((await import("@codemirror/legacy-modes/mode/rust")).rust),
  go: async () => stream((await import("@codemirror/legacy-modes/mode/go")).go),
  c: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).c),
  cpp: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).cpp),
  csharp: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).csharp),
  kotlin: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).kotlin),
  python: async () => stream((await import("@codemirror/legacy-modes/mode/python")).python),
  shell: async () => stream((await import("@codemirror/legacy-modes/mode/shell")).shell),
  curl: async () => loadLanguage("shell"),
  yaml: async () => stream((await import("@codemirror/legacy-modes/mode/yaml")).yaml),
  toml: async () => stream((await import("@codemirror/legacy-modes/mode/toml")).toml),
  properties: async () => stream((await import("@codemirror/legacy-modes/mode/properties")).properties),
  json: async () => (await import("@codemirror/lang-json")).json(),
  css: async () => stream((await import("@codemirror/legacy-modes/mode/css")).css),
  xml: async () => stream((await import("@codemirror/legacy-modes/mode/xml")).xml),
  html: async () => {
    const [xml, css, js] = await Promise.all([import("@codemirror/legacy-modes/mode/xml"), import("@codemirror/legacy-modes/mode/css"), import("@codemirror/legacy-modes/mode/javascript")]);
    return stream(htmlMixed(xml.html, css.css, js.javascript));
  },
  sql: async () => (await import("@codemirror/lang-sql")).sql(),
  diff: async () => stream((await import("@codemirror/legacy-modes/mode/diff")).diff),
  http: async () => stream((await import("@codemirror/legacy-modes/mode/http")).http),
  log: async () => stream(logMode),
  dockerfile: async () => stream((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile),
  gitignore: async () => stream(gitignoreMode),
  markdown: async () => {
    const [{ markdown }, { GFM }, yaml] = await Promise.all([import("@codemirror/lang-markdown"), import("@lezer/markdown"), loadLanguage("yaml")]);
    return markdown({
      extensions: [GFM, { wrap: frontmatterWrap(yaml.language.parser) }],
      codeLanguages: (info) => fenceLanguage(info),
    });
  },
};

const cache = new Map<LanguageId, Promise<LanguageSupport>>();

/** The CodeMirror support of a language, loaded once on first use. */
export function loadLanguage(id: LanguageId): Promise<LanguageSupport> {
  let p = cache.get(id);
  if (!p) {
    p = loaders[id]();
    p.catch(() => cache.delete(id));
    cache.set(id, p);
  }
  return p;
}

export type { Language };

/** Loads the languages a Markdown text names in its fences, so a parse of it covers the nested code. */
export async function preloadFences(text: string): Promise<void> {
  const seen = new Set<LanguageId>();
  for (const m of text.matchAll(/^[ \t]*(?:```+|~~~+)[ \t]*([^\s`{]+)/gm)) {
    const id = resolveLanguage(m[1]);
    if (id && !seen.has(id)) seen.add(id);
  }
  await Promise.all([...seen].map((id) => languageDescription(id).load().catch(() => undefined)));
}

/** Brackets are coloured by depth in these languages only. */
export const BRACKET_LANGUAGES: ReadonlySet<LanguageId> = new Set(LANGUAGE_IDS.filter((id) => !["markdown", "html", "xml", "log", "diff", "gitignore", "http"].includes(id)));
