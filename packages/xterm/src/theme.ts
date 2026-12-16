import type { ITheme } from "@xterm/xterm";

const SLOTS: [keyof ITheme, string][] = [
  ["background", "--sunk"],
  ["foreground", "--fg"],
  ["cursor", "--d2"],
  ["cursorAccent", "--sunk"],
  ["selectionBackground", "--selection"],
];

/** ANSI colours with the tones and lightness steps of Kedalion 1.x: dim text (`brightBlack`) stays a real mid grey, so Claude's hints and status line keep their hierarchy. */
const ANSI_DARK: Partial<ITheme> = {
  black: "#121317",
  red: "#ff6b6b",
  green: "#3ddc97",
  yellow: "#f5b83d",
  blue: "#5fb4ff",
  magenta: "#8b93a1",
  cyan: "#9ee6c0",
  white: "#a6acb7",
  brightBlack: "#6c727d",
  brightRed: "#ff6b6b",
  brightGreen: "#3ddc97",
  brightYellow: "#f5b83d",
  brightBlue: "#5fb4ff",
  brightMagenta: "#8b93a1",
  brightCyan: "#9ee6c0",
  brightWhite: "#eceef2",
};

const ANSI_LIGHT: Partial<ITheme> = {
  black: "#ffffff",
  red: "#dc2626",
  green: "#059669",
  yellow: "#b45309",
  blue: "#2563eb",
  magenta: "#64748b",
  cyan: "#047857",
  white: "#4b5b6c",
  brightBlack: "#7c8a99",
  brightRed: "#dc2626",
  brightGreen: "#059669",
  brightYellow: "#b45309",
  brightBlue: "#2563eb",
  brightMagenta: "#64748b",
  brightCyan: "#047857",
  brightWhite: "#17212c",
};

function isLight(hex: string): boolean {
  const m = /^#([0-9a-f]{6})/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1]!, 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 128;
}

/** Builds an xterm theme: surface, text, cursor and selection from Nocturne tokens (`read` gives a token's resolved colour, empty when unset), the ANSI colours from the light or dark palette above. */
export function xtermTheme(read: (token: string) => string): ITheme {
  const theme: Record<string, string> = {};
  for (const [slot, token] of SLOTS) {
    const value = read(token).trim();
    if (value) theme[slot] = value;
  }
  return { ...(isLight(theme.background ?? "") ? ANSI_LIGHT : ANSI_DARK), ...theme } as ITheme;
}

export type FindColors = {
  matchBackground: string;
  matchBorder: string;
  matchOverviewRuler: string;
  activeMatchBackground: string;
  activeMatchBorder: string;
  activeMatchColorOverviewRuler: string;
};

/** The find addon only takes `#RRGGBB`. */
export function findColors(read: (token: string) => string): FindColors {
  const mark = read("--info").trim() || "#808080";
  const active = read("--warn").trim() || "#808080";
  return {
    matchBackground: mark,
    matchBorder: mark,
    matchOverviewRuler: mark,
    activeMatchBackground: active,
    activeMatchBorder: active,
    activeMatchColorOverviewRuler: active,
  };
}

/** Resolves any CSS colour of a token (`light-dark`, `oklch`, `color-mix`) to `#rrggbb` (`rgba()` when translucent) through a canvas; the raw value when no canvas. */
export function createColorReader(root: Element = document.documentElement): (token: string) => string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const probe = document.createElement("span");
  probe.style.display = "none";
  return (token) => {
    if (!probe.isConnected) root.appendChild(probe);
    probe.style.color = "";
    probe.style.color = `var(${token})`;
    const computed = getComputedStyle(probe).color;
    if (!computed || !ctx) return computed;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = computed;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if (a === 0) return "";
    if (a !== undefined && a < 255) return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
    const hex = (n: number | undefined) => (n ?? 0).toString(16).padStart(2, "0");
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  };
}

export const readFontMono = (root: Element = document.documentElement): string => `"Geist Mono", ${getComputedStyle(root).getPropertyValue("--font-mono").trim() || "monospace"}`;
