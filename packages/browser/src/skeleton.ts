import { AppError } from "@kedalion/contract";

/** Body of a skeleton stub; the named plan group replaces it. */
export function notImplemented(group: string): never {
  throw new AppError("internal", "notImplemented", `Not implemented yet (${group})`);
}
