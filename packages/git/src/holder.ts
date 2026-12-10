import { late } from "@kedalion/core";
import type { GitService } from "./service";

/** The git service the routes use; set by the module's `start`. */
export const gitHolder = late<GitService>("git service");
