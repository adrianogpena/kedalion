import type { Confirm } from "@kedalion/core";
import type { FilesService } from "@kedalion/files";
import type { BrowserService } from "../types";
import type { BrowserStores } from "../ext/g1";
import type { BrowserSockets } from "../ext/g15";

/** What the routes read; g17's start fills the getters. The optional ones have the defaults named per field. */
export interface RouteDeps {
  service(): BrowserService;
  stores(): BrowserStores;
  sockets(): BrowserSockets;
  /** The files service for `browser.openFile`; default `getFiles()` of `@kedalion/files`. */
  files?(): Pick<FilesService, "fs">;
  /** `ModuleContext.confirm.ask` for `browser.clearSiteData`; without it the route clears at once. */
  confirm?: Confirm["ask"];
  /** `browser.knowledgeSites`; when given, `browser.site.set` refuses origins outside it like the tools do. */
  knowledgeSites?(): readonly string[];
  /** Parsed `browser.profiles`; when given, `browser.site.set` also accepts `profile:<name>` keys of these. */
  profiles?(): readonly { name: string }[];
  now?(): number;
}
