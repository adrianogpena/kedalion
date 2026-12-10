import { type ToolAnnotations, tool } from "@kedalion/contract";
import type { ToolCtx } from "@kedalion/mcp/context";
import type { z } from "zod";

/** `tool` with the MCP `ToolCtx` fixed, so handlers need no annotation. */
export function ptool<S extends z.ZodObject>(def: {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  handler: (ctx: ToolCtx, args: z.output<S>) => unknown | Promise<unknown>;
}) {
  return tool<ToolCtx, S>(def);
}
