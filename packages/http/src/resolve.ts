import { AppError } from "@kedalion/contract";
import type { DataEnvironment } from "@kedalion/contract/data-store";

export const VAR_REFERENCE = /\{\{\s*(\$?[\w.-]+)\s*\}\}/g;
export const BUILTINS = ["$uuid", "$timestamp", "$isoTimestamp", "$randomInt"] as const;

export interface ResolverOptions {
  vars?: Record<string, string>;
  env?: DataEnvironment;
  /** Stored value of a secret variable of `env` (undefined when not set). */
  secret?: (name: string) => Promise<string | undefined>;
  now?: () => number;
}

export interface Resolver {
  /** `{{name}}` replaced; unknown names stay literal and are collected in `missing()`. */
  resolve(text: string): Promise<string>;
  /** Names of `text` that come from a secret variable of the environment. */
  secretNames(text: string): string[];
  /** Loaded secret values by variable name. */
  secretValues(): Map<string, string>;
  /** Unknown names in order of first use. */
  missing(): string[];
  /** Throws `unknownVariable` listing every unknown name. */
  check(): void;
}

export function referencedNames(text: string): string[] {
  return [...text.matchAll(VAR_REFERENCE)].map((m) => m[1]!);
}

export function createResolver(opts: ResolverOptions = {}): Resolver {
  const clock = (opts.now ?? Date.now)();
  const vars = opts.vars ?? {};
  const envVars = new Map((opts.env?.vars ?? []).filter((v) => v.enabled).map((v) => [v.name, v]));
  const secrets = new Map<string, string>();
  const missing: string[] = [];

  const isSecret = (name: string) => !Object.hasOwn(vars, name) && envVars.get(name)?.secret === true;

  async function lookup(name: string): Promise<string | undefined> {
    if (Object.hasOwn(vars, name)) return vars[name];
    const v = envVars.get(name);
    if (v) {
      if (!v.secret) return v.value;
      if (secrets.has(name)) return secrets.get(name);
      const value = await opts.secret?.(name);
      if (value) {
        secrets.set(name, value);
        return value;
      }
      return undefined;
    }
    return undefined;
  }

  return {
    async resolve(text) {
      const names = referencedNames(text);
      if (names.length === 0) return text;
      const values = new Map<string, string | undefined>();
      for (const name of new Set(names)) values.set(name, await lookup(name));
      return text.replace(VAR_REFERENCE, (whole, name: string) => {
        const value = values.get(name) ?? builtin(name);
        if (value !== undefined) return value;
        if (!missing.includes(name)) missing.push(name);
        return whole;
      });
    },
    secretNames: (text) => [...new Set(referencedNames(text).filter(isSecret))],
    secretValues: () => secrets,
    missing: () => [...missing],
    check() {
      if (missing.length > 0) {
        throw new AppError("invalid", "unknownVariable", `Unknown variables: ${missing.join(", ")}.`, null, { names: [...missing] });
      }
    },
  };

  function builtin(name: string): string | undefined {
    switch (name) {
      case "$uuid":
        return crypto.randomUUID();
      case "$timestamp":
        return String(Math.floor(clock / 1000));
      case "$isoTimestamp":
        return new Date(clock).toISOString();
      case "$randomInt":
        return String(Math.floor(Math.random() * 1001));
    }
    return undefined;
  }
}
