import { defineModule } from "@kedalion/core";
import { getFiles } from "@kedalion/files";
import { run } from "@kedalion/proc";
import { gitHolder } from "./holder";
import { gitRoutes } from "./routes";
import { createGitService } from "./service";

export const gitModule = defineModule({
  id: "git",
  routes: gitRoutes,
  start() {
    gitHolder.set(createGitService({ run, files: getFiles() }));
  },
  onQuit() {
    if (gitHolder.ready) gitHolder.get().stop();
  },
});
