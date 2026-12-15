import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { dashboardInvalid } from "../base/errors";
import type { DashboardRuntime, DashboardSource, PanelKind } from "../types";
import { buildCtx, dropTokenOnAuth } from "./ctx";
import { cleanSourceConfig } from "./sources";

const kindsInput = z.strictObject({});
const optionsInput = z.strictObject({ id: z.string(), config: z.unknown().optional(), payload: z.unknown().optional() });
const optionOutput = z.strictObject({ options: z.array(z.strictObject({ value: z.string(), label: z.string() })) });

/** Every option id used by a field of the catalog. */
export function optionIds(kinds: readonly PanelKind[]): string[] {
  const ids = new Set<string>();
  for (const k of kinds) for (const f of k.fields) if (f.options) ids.add(f.options);
  return [...ids];
}

/** Option id -> the source whose action of the same name lists the options. */
export function optionSources(kinds: readonly PanelKind[], sources: readonly DashboardSource[]): Map<string, DashboardSource> {
  const map = new Map<string, DashboardSource>();
  for (const id of optionIds(kinds)) {
    const s = sources.find((x) => x.id === id && x.actions?.[id]);
    if (s) map.set(id, s);
  }
  return map;
}

/** Turns an option source result into value/label pairs. */
export function normaliseOptions(raw: unknown): { value: string; label: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { value: string; label: string }[] = [];
  for (const o of raw) {
    if (typeof o === "string") out.push({ value: o, label: o });
    else if (o && typeof o === "object") {
      const { value, label } = o as { value?: unknown; label?: unknown };
      if (typeof value === "string" || typeof value === "number") out.push({ value: String(value), label: typeof label === "string" ? label : String(value) });
    }
  }
  return out;
}

/** `dashboard.kinds` and `dashboard.options`. */
export function catalogRoutes(kinds: () => PanelKind[], sources: readonly DashboardSource[], rt: () => DashboardRuntime): RouteImpl[] {
  return [
    {
      def: route({ id: "dashboard.kinds", input: kindsInput, output: z.unknown() }),
      handler() {
        return { kinds: JSON.parse(JSON.stringify(kinds())) as PanelKind[] };
      },
    },
    {
      def: route({ id: "dashboard.options", input: optionsInput, output: optionOutput }),
      async handler(i: z.infer<typeof optionsInput>, c) {
        const source = optionSources(kinds(), sources).get(i.id);
        const action = source?.actions?.[i.id];
        if (!source || !action) throw dashboardInvalid(`unknown option source: ${i.id}`);
        const r = rt();
        const { ctx, bases } = buildCtx(r, c.signal);
        const value = await dropTokenOnAuth(r, bases, () => action(i.payload, cleanSourceConfig(source, i.config), ctx));
        return { options: normaliseOptions(value) };
      },
    },
  ];
}
