/** Typed wrappers of the routes the Explorer calls (types: `ExplorerRoutes` in `@kedalion/contract/explorer`). Reject with the ui `RpcError`. */
import type { ExplorerRoutes, ExplorerStreams } from "@kedalion/contract/explorer";
import { rpc, rpcStream } from "../../ui/src/core/rpc";

export type ExplorerCall = <N extends keyof ExplorerRoutes>(name: N, input: ExplorerRoutes[N]["input"]) => Promise<ExplorerRoutes[N]["reply"]>;
export type ExplorerStream = <N extends keyof ExplorerStreams>(
  name: N,
  input: ExplorerStreams[N]["input"],
  onLine: (line: ExplorerStreams[N]["line"]) => void,
  signal?: AbortSignal,
) => Promise<void>;

export const call: ExplorerCall = async (name, input) => (await rpc(name, input as never)) as ExplorerRoutes[typeof name]["reply"];
/** Resolves without an error when `signal` aborts. */
export const stream: ExplorerStream = (name, input, onLine, signal) => rpcStream(name, input as never, (line) => onLine(line as never), signal);
