import { onTopic } from "../../../ui/src/core/socket";
import { api } from "../api";
import type { SourceState } from "../types";

const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : "");

/**
 * Registers `source` with its config (`collectors.register` -> key), then follows `collector.<key>` (data) and
 * `collectorState.<key>` (state). Each push calls `on(lastData, lastState)`. A registration failure is reported as an
 * error state. The returned function unsubscribes (also while the key is still pending).
 */
export function subscribeSource(
  source: string,
  config: Record<string, unknown> | undefined,
  on: (data: unknown, state: SourceState | undefined) => void,
): () => void {
  let data: unknown;
  let state: SourceState | undefined;
  let stopped = false;
  const offs: (() => void)[] = [];
  api.register(source, config).then(
    (key) => {
      if (stopped) return;
      offs.push(
        onTopic(`collector.${key}`, (d) => {
          data = d;
          if (!stopped) on(data, state);
        }),
        onTopic(`collectorState.${key}`, (s) => {
          state = s as SourceState;
          if (!stopped) on(data, state);
        }),
      );
    },
    (e: unknown) => {
      if (stopped) return;
      const code = e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : "upstream";
      state = { ok: false, error: { code, message: messageOf(e) }, fetchedAt: null };
      on(data, state);
    },
  );
  return () => {
    stopped = true;
    for (const off of offs.splice(0)) off();
  };
}
