export const PASTE_LARGE = 5120;
export const PASTE_HISTORY = 10;

export function pasteNeedsWarning(text: string): boolean {
  return text.length > PASTE_LARGE || /[\r\n]/.test(text);
}

export function pasteSummary(text: string, maxLines = 5, maxWidth = 120): { lines: number; chars: number; preview: string } {
  const all = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  const preview = all
    .slice(0, maxLines)
    .map((l) => (l.length > maxWidth ? `${l.slice(0, maxWidth)}…` : l))
    .join("\n");
  return { lines: all.length, chars: text.length, preview: all.length > maxLines ? `${preview}\n…` : preview };
}

export function continuationOf(shell: string | undefined): string {
  switch (shell) {
    case "bash":
    case "zsh":
    case "sh":
    case "fish":
    case "git-bash":
    case "wsl":
      return " \\\n";
    case "pwsh":
    case "powershell":
      return " `\n";
    case "cmd":
      return " ^\n";
    default:
      return " ";
  }
}

const ESCAPES =
  /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?|\x9d[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?|\x1b[PX^_][^\x1b\x9c]*(?:\x1b\\|\x9c)?|\x1b[ -/]*[0-~]?/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * Strips escape sequences (injected bracketed-paste markers too) and control characters except tab
 * and newline; CRLF and lone CR become LF; trailing whitespace is dropped. With `bracketed` the lines
 * stay; otherwise they join with the shell's continuation.
 */
export function sanitizePaste(text: string, opts: { bracketed: boolean; shell?: string }): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(ESCAPES, "")
    .replace(CONTROLS, "")
    .replace(/\s+$/, "")
    .split("\n");
  return opts.bracketed ? lines.join("\n") : lines.join(continuationOf(opts.shell));
}

export const trimCopied = (text: string): string => text.replace(/ +$/gm, "");

export function placeholderAt(text: string, col: number): { n: number; lines: number } | null {
  const found = [...text.matchAll(/\[Pasted text #(\d+)(?: \+(\d+) lines)?\]/g)];
  if (!found.length) return null;
  const at = (m: RegExpMatchArray) => m.index ?? 0;
  const under = found.find((m) => col >= at(m) && col <= at(m) + m[0].length);
  const before = found.filter((m) => at(m) <= col).pop();
  const m = under ?? before ?? found[0]!;
  return { n: Number(m[1]), lines: Number(m[2] ?? 0) };
}

/** The last reviewed pastes of a pane, numbered #1.. in order of paste. */
export function createPasteHistory(): { add(text: string): number; get(n: number): string | undefined; set(n: number, text: string): void; last(): number | undefined } {
  const items: { n: number; text: string }[] = [];
  let counter = 0;
  return {
    add(text) {
      counter += 1;
      items.push({ n: counter, text });
      if (items.length > PASTE_HISTORY) items.shift();
      return counter;
    },
    get: (n) => items.find((i) => i.n === n)?.text,
    set(n, text) {
      const it = items.find((i) => i.n === n);
      if (it) it.text = text;
    },
    last: () => items[items.length - 1]?.n,
  };
}
