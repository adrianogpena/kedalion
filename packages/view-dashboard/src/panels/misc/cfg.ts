import type { PanelConfig } from "@kedalion/contract/dashboard";

export const str = (c: PanelConfig, k: string, d = ""): string => (typeof c[k] === "string" ? (c[k] as string) : d);
export const num = (c: PanelConfig, k: string, d = 0): number => (typeof c[k] === "number" && Number.isFinite(c[k]) ? (c[k] as number) : d);
export const bool = (c: PanelConfig, k: string, d = false): boolean => (typeof c[k] === "boolean" ? (c[k] as boolean) : d);
export const list = (c: PanelConfig, k: string, d: string[] = []): string[] =>
  Array.isArray(c[k]) ? (c[k] as unknown[]).filter((x): x is string => typeof x === "string") : d;
