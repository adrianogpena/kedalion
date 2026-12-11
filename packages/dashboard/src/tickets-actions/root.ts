import { stat } from "node:fs/promises";
import type { DashboardRuntime } from "../types";
import { TICKETS_ROOT_ID } from "./files";

/** Registers the tickets folder with the files service when it exists; a failure (files not started) is logged. */
export async function registerTicketsRoot(rt: DashboardRuntime): Promise<void> {
  try {
    if (!rt.ticketsRoot || !(await stat(rt.ticketsRoot).then((s) => s.isDirectory(), () => false))) return;
    rt.mctx.ctx.files.registerRoot(rt.ticketsRoot, TICKETS_ROOT_ID);
  } catch (err) {
    rt.mctx.log.warn(`The tickets folder could not be registered: ${err instanceof Error ? err.message : String(err)}`);
  }
}
