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
const sending = new Set<Promise<void>>();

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
  const timer = setTimeout(() => send(key, value), timing.uiStateDebounceMs);
  pending.set(key, { value, timer });
}

/** Sends every waiting value now; resolves once all of them, and the ones already on the way, are answered. */
export async function flushUiState(): Promise<void> {
  for (const [key, { value, timer }] of [...pending]) {
    clearTimeout(timer);
    send(key, value);
  }
  await Promise.all(sending);
}

function send(key: string, value: unknown): void {
  pending.delete(key);
  const p: Promise<void> = rpc<StatePut>("ui.state.put", { key, value }).then(
    () => void sending.delete(p),
    (e: unknown) => {
      sending.delete(p);
      console.warn(`ui state ${key}:`, e);
    },
  );
  sending.add(p);
}
