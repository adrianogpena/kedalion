import "../../../packages/nocturne/src/nocturne.css";
import { sprite } from "../../../packages/nocturne/src/sprite.js";
import "../../../packages/ui/src/shell/shell.css";
import "../../../packages/ui/src/overlays/overlays.css";
import "../../../packages/ui/src/settings/settings.css";
import "../../../packages/ui/src/settings-pages/settings-pages.css";
import { schema } from "../../../packages/ui/src/core/config";
import { startSession, rpc } from "../../../packages/ui/src/core/rpc";
import { route } from "../../../packages/ui/src/core/router";
import { connect, popout } from "../../../packages/ui/src/core/socket";
import { mountLabelTooltips } from "../../../packages/ui/src/core/tooltips";
import { mountKeys } from "../../../packages/ui/src/keys";
import { mountOverlays } from "../../../packages/ui/src/overlays";
import { captureRunning, mountSettings } from "../../../packages/ui/src/settings";
import { registerGeneralPages } from "../../../packages/ui/src/settings-pages";
import { mountShell } from "../../../packages/ui/src/shell";
import { registerAgentsView, offerStatusline } from "../../../packages/view-agents/src/index";
import { registerBrowserView } from "../../../packages/view-browser/src/index";
import { registerDashboardView, registeredKinds } from "../../../packages/view-dashboard/src/index";
import { registerExplorerView } from "../../../packages/view-explorer/src/index";
import { appStrings } from "@kedalion/strings";
import { kindTitle } from "../../../packages/view-dashboard/src/kinds";
import { flattenRailIcons } from "./views";

const DEV_HOME = /[\\/]\.kedalion-dev$/;

async function isDevHome(): Promise<boolean> {
  try {
    const info = await rpc("info", {});
    const { dataDir: dir, dev } = (info ?? {}) as { dataDir?: unknown; dev?: unknown };
    return dev === true || (typeof dir === "string" && DEV_HOME.test(dir));
  } catch {
    return false;
  }
}

/** In dev, reloads the page when `bun run dev:window` finishes a rebuild (it rewrites `reload.txt`). */
function watchRebuilds(): void {
  let last: string | undefined;
  setInterval(async () => {
    try {
      const r = await fetch("/reload.txt", { cache: "no-store" });
      if (!r.ok) return;
      const stamp = await r.text();
      if (last !== undefined && stamp !== last) location.reload();
      last = stamp;
    } catch {}
  }, 1000);
}

async function boot(root: HTMLElement): Promise<void> {
  document.body.insertAdjacentHTML("afterbegin", sprite);
  await startSession();
  connect();
  mountOverlays(root);
  mountKeys(root);
  mountLabelTooltips(document.body);

  const dev = await isDevHome();
  if (dev) watchRebuilds();
  if (location.hash.startsWith("#/dev") && dev) {
    const { mountDevPage } = await import("./dev");
    mountDevPage(root);
    return;
  }

  registerDashboardView();
  registerAgentsView();
  registerExplorerView();
  registerBrowserView({ panelKinds: () => registeredKinds().map((id) => ({ id, title: kindTitle(id) })) });
  mountShell(root);
  flattenRailIcons(root);
  const settingsRoot = document.createElement("div");
  settingsRoot.className = "app-settings";
  settingsRoot.style.cssText = "position:fixed;inset:0;z-index:20";
  if (popout === undefined) {
    settingsRoot.dataset.float = "";
    settingsRoot.addEventListener("pointerdown", (e) => {
      if (e.target === settingsRoot) settingsRoot.querySelector<HTMLElement>("[data-act=close]")?.click();
    });
  }
  root.append(settingsRoot);
  route.subscribe((r) => {
    settingsRoot.hidden = r.view !== "settings";
  });
  settingsRoot.hidden = route.get().view !== "settings";
  mountSettings(settingsRoot, { onlyView: popout !== undefined });
  registerGeneralPages();
  schema.subscribe(() => captureRunning());
  captureRunning();
  if (popout === undefined) void offerStatusline();
}

const root = document.getElementById("app");
if (root) {
  boot(root).catch((e: unknown) => {
    console.error(e);
    root.textContent = appStrings.bootFailed;
  });
}
