/** Seams the `sql` session code (g15) fills; the defaults make the base module work without it. */
export interface DataHooks {
  /** True when the `ui` session of the connection has a pending transaction. */
  hasPending(connectionId: string): boolean;
  /** Closes the sessions of a connection (`changed`: idle `mcp` sessions and an idle `ui` session; `deleted`: all). */
  closeSessions(connectionId: string, why: "changed" | "deleted"): void;
}

export const dataHooks: DataHooks = {
  hasPending: () => false,
  closeSessions: () => {},
};

export function setDataHooks(h: Partial<DataHooks>): void {
  Object.assign(dataHooks, h);
}
