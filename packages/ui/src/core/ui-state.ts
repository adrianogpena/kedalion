import { rpc, type RouteShape } from "./rpc";
import { timing } from "./internal";

type Rec = Record<string, unknown>;
type StateGet = RouteShape & {
  id: "ui.state.get";
  input: { _zod: { input: { key: string } } };
  output: { _zod: { output: { value: Rec | null } } };
};
type StatePut = RouteShape & {
  id: "ui.state.put";
  input: { _zod: { input: { key: string; value: unknown } } };
  output: { _zod: { output: { ok: true } } };
};

const pending = new Map<string, { value: unknown; timer: ReturnType<typeof setTimeout> }>();

export async function loadUiState<T>(key: string): Promise<T | undefined> {
  const queued = pending.get(key);
  if (queued) return queued.value as T;
  const res = await rpc<StateGet>("ui.state.get", { key });
  return (res.value ?? undefined) as T | undefined;
}

/** Saves `value` under `key` after a short pause; a newer value for the same key replaces the waiting one. */
export function saveUiState(key: string, value: unknown): void {
  const prev = pending.get(key);
  if (prev) clearTimeout(prev.timer);
  const timer = setTimeout(() => {
    pending.delete(key);
    rpc<StatePut>("ui.state.put", { key, value }).catch((e: unknown) => console.warn(`ui state ${key}:`, e));
  }, timing.uiStateDebounceMs);
  pending.set(key, { value, timer });
}
