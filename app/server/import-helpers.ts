// g17: what the importer needs from the module packages (store imports none of them).
// Spec: import.md L14-32 (rules: strict schema, wildcard filter, per-item drops), L128-131 (approvals).
import type { ImportHelpers } from "@kedalion/store/import/types";
import { notImplemented, type App } from "./types";

export function createImportHelpers(_app: App): ImportHelpers {
  return notImplemented("g17");
}
