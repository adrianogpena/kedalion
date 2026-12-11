/**
 * Typed wrappers of the `agents.*` routes and `terminal.open` (shared; real code, not stubs).
 * Reply types: `AgentsRoutes` in `@kedalion/contract/agents`. All reject with the ui `RpcError`.
 */
import type { AgentsRoutes, SearchLine } from "@kedalion/contract/agents";
import { rpc, rpcStream } from "../../ui/src/core/rpc";

export type AgentsCall = <N extends keyof AgentsRoutes>(name: N, input: AgentsRoutes[N]["input"]) => Promise<AgentsRoutes[N]["reply"]>;

/** `agents.<name>` request/reply. */
export const call: AgentsCall = async (name, input) => (await rpc(`agents.${name}`, input as never)) as AgentsRoutes[typeof name]["reply"];

/** `agents.search` NDJSON stream; resolves at the end of the stream or when `signal` aborts. */
export const search = (q: string, onLine: (line: SearchLine) => void, signal?: AbortSignal): Promise<void> =>
  rpcStream("agents.search", { q } as never, (line) => onLine(line as SearchLine), signal);

export interface OpenTerminalOptions {
  cols: number;
  rows: number;
  launcher?: { kind: string; args?: unknown };
  dir?: string;
}

/** `terminal.open` -> `{session, ticket}` (packages/terminal/src/open.ts:65). */
export const openTerminal = async (opts: OpenTerminalOptions): Promise<{ session: string; ticket: string }> =>
  (await rpc("terminal.open", opts as never)) as { session: string; ticket: string };
