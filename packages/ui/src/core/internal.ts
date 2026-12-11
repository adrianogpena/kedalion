import { signal, type Signal } from "./signal";

export type ConnectionState = "connecting" | "open" | "lost" | "ended" | "stopped";

export const connection: Signal<ConnectionState> = signal<ConnectionState>("connecting");

/** Delays in milliseconds; tests lower them. */
export const timing = {
  startingRetryMs: 300,
  startingRetries: 100,
  lostAfterMs: 3000,
  backoffStartMs: 1000,
  backoffMaxMs: 5000,
  uiStateDebounceMs: 300,
};

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
