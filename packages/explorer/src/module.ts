import { defineModule, type ModuleLog } from "@kedalion/core";
import { createJournal, flushJournal, journalHolder } from "./journal";
import { explorerMigration1 } from "./migrations";
import { explorerDb, explorerRoutes } from "./routes";
import { editorGroup, explorerGroup } from "./settings";

let moduleLog: ModuleLog | undefined;

/** The `explorer` feature module (server part): settings, layout, recovery journal. */
export const explorerModule = defineModule({
  id: "explorer",
  routes: explorerRoutes,
  settings: { ...explorerGroup, ...editorGroup },
  migrations: [explorerMigration1],
  start(mctx) {
    moduleLog = mctx.log;
    explorerDb.set(mctx.db);
    const journal = createJournal(mctx.db);
    journal.rebuild();
    journalHolder.set(journal);
  },
  async onQuit() {
    await flushJournal();
  },
  restore() {
    if (journalHolder.ready) moduleLog?.info(`journal rows: ${journalHolder.get().count()}`);
  },
});
