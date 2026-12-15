import { html } from "@kedalion/nocturne/escaping.js";
import { setting } from "../core/config";
import { route } from "../core/router";
import { rpc, type RouteShape } from "../core/rpc";
import { notify as realNotify, type Notify } from "../core/services";
import { uiSettingsDataStrings as settingsDataStrings } from "@kedalion/strings";
import { messageOf } from "./info";

const S = settingsDataStrings.mcp;
const ERR_KEY = "settings.data.mcp";

export type McpServer = { key: string; url: string; tools: { name: string; calls: number }[] };

export type McpDeps = {
  status?: () => Promise<McpServer[]>;
  notify?: Pick<Notify, "errorBar">;
  setting?: (key: string) => unknown;
};

const status = async (): Promise<McpServer[]> =>
  ((await rpc<RouteShape>("data.mcp.status", {} as never)) as { servers: McpServer[] }).servers;

/** Settings > Data > MCP: each server with its tools and call counts. Returns the cleanup. */
export function mountMcpStatus(host: HTMLElement, deps: McpDeps = {}): () => void {
  const read = deps.status ?? status;
  const out = deps.notify ?? realNotify;
  const value = deps.setting ?? setting;
  let dead = false;
  const root = document.createElement("div");
  host.append(root);

  const serverHtml = (s: McpServer) => {
    const off = s.key === "kedalion-browser" && value("browser.agentTools") === false;
    const tools = [...s.tools].sort((a, b) => a.name.localeCompare(b.name));
    return html`<div class="sp-server" data-server="${s.key}"><header><b>${s.key}</b><span class="sp-mono sp-faint">${s.url}</span></header>${
      off
        ? html`<span class="sp-faint">${S.off} (<a href="#/settings/browser" data-act="goto" data-arg="browser">${S.offLink}</a>)</span>`
        : html`<details><summary class="nc-label">${S.calls(tools.length)}</summary><dl class="sp-kv">${tools.map(
            (t) => html`<dt class="sp-mono">${t.name}</dt><dd class="nc-num">${t.calls}</dd><dd></dd>`,
          )}</dl></details>`
    }</div>`;
  };

  async function load(): Promise<void> {
    try {
      const servers = await read();
      if (dead) return;
      out.errorBar(ERR_KEY, undefined);
      root.innerHTML = String(html`<p class="st-intro">${S.intro}</p>${servers.map(serverHtml)}`);
    } catch (e) {
      if (!dead) out.errorBar(ERR_KEY, S.loadFailed(messageOf(e)));
    }
  }

  let shown = route.get().view === "settings";
  const offRoute = route.subscribe((r) => {
    const now = r.view === "settings";
    if (now && !shown) void load();
    shown = now;
  });
  void load();

  return () => {
    dead = true;
    offRoute();
    out.errorBar(ERR_KEY, undefined);
    root.remove();
  };
}
