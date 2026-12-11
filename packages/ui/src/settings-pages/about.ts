import { html } from "@kedalion/nocturne/escaping.js";
import { notify } from "../core/services";
import { settingsPagesStrings as P } from "../strings/settings-pages";
import { loadInfo, messageOf, openFolder, type AppInfo } from "./info";

const A = P.about;
const ERR_KEY = "settings.about";

function listeningPort(i: AppInfo): string {
  const fromLocation = typeof location !== "undefined" ? location.port : "";
  return fromLocation || (i.port !== undefined ? String(i.port) : "");
}

function startedText(ms: number): string {
  return new Date(ms).toLocaleString();
}

/** About: version, commit (hidden when empty), Bun, platform, data folder, start time, listening port. */
export function mountAbout(host: HTMLElement): () => void {
  let dead = false;
  host.innerHTML = String(html`<p class="st-intro">${A.intro}</p><div id="sp-about-body"><p class="sp-faint">${A.loading}</p></div>`);
  const body = host.querySelector("#sp-about-body") as HTMLElement;

  void loadInfo().then((i) => {
    if (dead) return;
    if (!i) {
      body.innerHTML = String(html`<p class="sp-faint" role="alert">${A.loadFailed}</p>`);
      return;
    }
    body.innerHTML = String(html`<dl class="sp-kv">
      <dt>${A.version}</dt><dd>${i.version}</dd><dd></dd>
      ${i.commit ? html`<dt>${A.commit}</dt><dd class="sp-mono" data-row="commit">${i.commit}</dd><dd></dd>` : ""}
      <dt>${A.bun}</dt><dd>${i.bun}</dd><dd></dd>
      <dt>${A.platform}</dt><dd>${i.platform} ${i.arch}</dd><dd></dd>
      <dt>${A.dataFolder}</dt><dd class="sp-mono">${i.dataDir}</dd><dd><button class="nc-btn" data-size="sm" type="button" data-act="open-data">${A.open}</button></dd>
      <dt>${A.started}</dt><dd>${startedText(i.startedAt)}</dd><dd></dd>
      <dt>${A.port}</dt><dd data-row="port">${listeningPort(i)}</dd><dd></dd></dl>`);
  });

  const onClick = (ev: Event): void => {
    const a = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-act="open-data"]');
    if (!a) return;
    notify.errorBar(ERR_KEY, undefined);
    void openFolder("data").catch((e) => notify.errorBar(ERR_KEY, P.openFailed(P.whatData, messageOf(e))));
  };
  host.addEventListener("click", onClick);
  return () => {
    dead = true;
    host.removeEventListener("click", onClick);
    notify.errorBar(ERR_KEY, undefined);
    host.innerHTML = "";
  };
}
