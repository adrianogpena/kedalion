import { late } from "@kedalion/core";
import type { RootedFs } from "./service";

/** The files service the routes use; set by the module's `start`. */
export const fsHolder = late<RootedFs>("files service");
