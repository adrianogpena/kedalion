import { topic } from "@kedalion/contract";
import { z } from "zod";

export const CHANGE_KINDS = ["created", "changed", "deleted", "renamed"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export interface Change {
  /** Relative to the root, forward slashes. For `renamed` the new path (= `to`). */
  path: string;
  kind: ChangeKind;
  from?: string;
  to?: string;
}

export interface Batch {
  /** The root id. */
  project: string;
  changes: Change[];
  /** Overrun or more than 2000 changes: reload everything loaded. `changes` is then empty. */
  overflow?: true;
}

export const changeSchema = z.strictObject({
  path: z.string(),
  kind: z.enum(CHANGE_KINDS),
  from: z.string().optional(),
  to: z.string().optional(),
});

export const batchSchema = z.strictObject({
  project: z.string(),
  changes: z.array(changeSchema),
  overflow: z.literal(true).optional(),
});

/** Published through `mctx.topics.publish("files.changes", batch)`. */
export const filesChanges = topic("files.changes", batchSchema);
