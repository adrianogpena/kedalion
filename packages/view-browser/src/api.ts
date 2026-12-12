/** Typed wrapper of the `browser.*` routes (types: `BrowserRoutes` in `@kedalion/contract/browser`). Rejects with the ui `RpcError`. */
import type { BrowserRoutes } from "@kedalion/contract/browser";
import { rpc } from "../../ui/src/core/rpc";

export type BrowserCall = <N extends keyof BrowserRoutes>(name: N, input: BrowserRoutes[N]["input"]) => Promise<BrowserRoutes[N]["reply"]>;

/** `browser.<name>` request/reply. */
export const call: BrowserCall = async (name, input) => (await rpc(`browser.${name}`, input as never)) as BrowserRoutes[typeof name]["reply"];
