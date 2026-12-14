import type { Extension } from "@codemirror/state";
import { resolveLanguage } from "./languages";

export type LanguageExtensionFactory = (ctx: Record<string, unknown>) => Extension[];

const registry = new Map<string, Set<{ factory: LanguageExtensionFactory }>>();
const listeners = new Set<() => void>();
const keyOf = (language: string) => resolveLanguage(language) ?? language;
const changed = () => {
  for (const listener of [...listeners]) listener();
};

/** Adds extensions to every editor of `language`, open ones included; returns the removal. */
export function registerLanguageExtensions(language: string, factory: LanguageExtensionFactory): () => void {
  const key = keyOf(language);
  const entry = { factory };
  const entries = registry.get(key) ?? new Set();
  registry.set(key, entries.add(entry));
  changed();
  return () => {
    if (entries.delete(entry)) changed();
  };
}

export function languageExtensions(language: string | undefined, ctx: Record<string, unknown>): Extension[] {
  if (!language) return [];
  return [...(registry.get(keyOf(language)) ?? [])].flatMap((e) => e.factory(ctx));
}

export function onLanguageExtensionsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
