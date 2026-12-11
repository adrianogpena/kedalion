import type { ITheme } from "@xterm/xterm";

const SLOTS: [keyof ITheme, string][] = [
  ["background", "--sunk"],
  ["foreground", "--fg"],
  ["cursor", "--fg"],
  ["cursorAccent", "--sunk"],
  ["selectionBackground", "--selection"],
  ["black", "--s2"],
  ["red", "--crit"],
  ["green", "--ok"],
  ["yellow", "--warn"],
  ["blue", "--info"],
  ["magenta", "--d2"],
  ["cyan", "--d3"],
  ["white", "--fg-muted"],
  ["brightBlack", "--fg-faint"],
  ["brightRed", "--crit"],
  ["brightGreen", "--ok"],
  ["brightYellow", "--warn"],
  ["brightBlue", "--info"],
  ["brightMagenta", "--d2"],
  ["brightCyan", "--d3"],
  ["brightWhite", "--fg"],
];

/** Builds an xterm theme from Nocturne tokens; `read` gives a token's resolved colour (empty when unset). */
export function xtermTheme(read: (token: string) => string): ITheme {
  const theme: Record<string, string> = {};
  for (const [slot, token] of SLOTS) {
    const value = read(token).trim();
    if (value) theme[slot] = value;
  }
  return theme as ITheme;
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

export const readFontMono = (root: Element = document.documentElement): string => getComputedStyle(root).getPropertyValue("--font-mono").trim() || "monospace";
