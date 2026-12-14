export const terminalStrings = {
  pasteTitleLines: "{n} lines",
  pasteTitleLarge: "{chars} characters",
  pasteReview: "Review the text before pasting it.",
  pasteSanitize: "Sanitize",
  pastePlain: "Paste",
  pasteMore: "…",
  pasteEditNone: "No pasted text placeholder found.",
  copied: "Copied",
  status: {
    connecting: "Connecting",
    reconnecting: "Reconnecting",
    ended: "Session ended",
    detached: "Taken over by another view",
    exited: "Exited with code {code}",
    exitedNoCode: "Exited",
  },
} as const;

export const fill = (text: string, params: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
