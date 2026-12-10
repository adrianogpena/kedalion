import { coreMigration1, type ModuleDef } from "@kedalion/core";
import { createTestModuleContext, type TestModuleContext } from "@kedalion/core/testing";
import { MCP_SERVERS } from "./config";
import { createRegistryHost, type CallResult, type RegistryHost } from "./registry";

export interface ToolHarness {
  mctx: TestModuleContext;
  host: RegistryHost;
  /** Calls a tool through the wrapper (validation, cap, `tool_call` row); `key` defaults to `kedalion-data`. */
  call(name: string, args?: unknown, opts?: { key?: string; launchId?: string | null; rpcId?: string | number; signal?: AbortSignal }): Promise<CallResult>;
  /** The text of the first content item. */
  text(r: CallResult): string;
}

/** A test module context with core migration 1 and a registry host over `modules`. */
export function createToolHarness(modules: ModuleDef[] = []): ToolHarness {
  const mctx = createTestModuleContext({ modules });
  coreMigration1.up(mctx.db);
  const host = createRegistryHost(mctx);
  return {
    mctx,
    host,
    call: (name, args, o = {}) =>
      host.call(o.key ?? MCP_SERVERS.data, name, args, { launchId: o.launchId ?? null, rpcId: o.rpcId ?? 1, signal: o.signal }),
    text: (r) => String(r.content[0]?.text ?? ""),
  };
}
