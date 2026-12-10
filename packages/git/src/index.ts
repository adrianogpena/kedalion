import { gitHolder } from "./holder";
import type { GitService } from "./service";

/** The git service for Explorer routes, Agents (light status) and the timesheet. */
export const getGit = (): GitService => gitHolder.get();

export { gitHolder } from "./holder";
export { gitModule } from "./module";
export { gitRoutes } from "./routes";
export { createGitService, type FileFrom, type GitDeps, type GitFileContent, type GitLightStatus, type GitService, type GitStatus, type InProgress, type StatusOptions } from "./service";
export { parsePorcelainV2, type GitBranch, type GitCode, type GitCommit, type GitFile, type GitGroup } from "./parse";
