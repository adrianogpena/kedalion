import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import type { LayoutStore } from "../types";

const state = z.strictObject({
  active: z.string(),
  layouts: z.array(z.strictObject({ id: z.string(), name: z.string(), items: z.array(z.unknown()) })),
});
const preset = z.looseObject({ id: z.string(), name: z.string(), kind: z.string(), w: z.number(), h: z.number() });
const vaultValue = z.union([z.literal(""), z.strictObject({ $vault: z.string() })]);

export const layoutsGetRoute = route({
  id: "dashboard.layouts.get",
  input: z.strictObject({}),
  output: z.strictObject({ state, unreadable: z.boolean() }),
});
export const layoutsSaveRoute = route({ id: "dashboard.layouts.save", input: z.strictObject({ state: z.unknown() }), output: state });
export const layoutsSecretRoute = route({
  id: "dashboard.layouts.secret",
  input: z.strictObject({ layoutId: z.string(), itemId: z.string(), key: z.string(), value: z.string() }),
  output: vaultValue,
});
export const presetsGetRoute = route({ id: "dashboard.presets.get", input: z.strictObject({}), output: z.array(preset) });
export const presetsSaveRoute = route({ id: "dashboard.presets.save", input: z.strictObject({ presets: z.unknown() }), output: z.array(preset) });

/** `dashboard.layouts.get|save|secret` and `dashboard.presets.get|save`. */
export function layoutRoutes(store: () => LayoutStore): RouteImpl[] {
  return [
    { def: layoutsGetRoute, handler: () => store().get() },
    { def: layoutsSaveRoute, handler: (i: { state: unknown }) => store().save(i.state) },
    { def: layoutsSecretRoute, handler: (i: { layoutId: string; itemId: string; key: string; value: string }) => store().setSecret(i.layoutId, i.itemId, i.key, i.value) },
    { def: presetsGetRoute, handler: () => store().presets() },
    { def: presetsSaveRoute, handler: (i: { presets: unknown }) => store().savePresets(i.presets) },
  ];
}
