import { RpcError } from "../../../ui/src/core/rpc";
import { notify, type Notify } from "../../../ui/src/core/services";
import { call as apiCall, type BrowserCall } from "../api";
import { browserSettingsStrings as S } from "@kedalion/strings";

const ERR_KEY = "browser.settings";
const REFUSALS = ["invalid", "forbidden", "notfound"];

export type ClearDataDeps = { call?: BrowserCall; notify?: Pick<Notify, "notice" | "errorBar"> };

export function formatFreed(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** The "Site data" section of the Browser page. The server asks before it deletes. */
export function mountClearData(host: HTMLElement, deps: ClearDataDeps = {}): () => void {
  const call = deps.call ?? apiCall;
  const out = deps.notify ?? notify;
  const section = document.createElement("section");
  section.className = "nc-setrows nc-cq";
  section.setAttribute("aria-label", S.siteData);
  section.innerHTML = `<h3 class="nc-label">${S.siteData}</h3><div class="nc-setrow" data-id="browser.clearSiteData"><span class="nc-setrow-name">${S.clearName}</span><small class="nc-setrow-note">${S.clearNote}</small><button class="nc-btn nc-setrow-ctl" type="button">${S.clearName}</button></div>`;
  host.append(section);
  const button = section.querySelector("button") as HTMLButtonElement;

  const clear = async (): Promise<void> => {
    button.disabled = true;
    out.errorBar(ERR_KEY, undefined);
    try {
      const res = await call("clearSiteData", {});
      if (!res.cancelled) out.notice(S.cleared(formatFreed(res.freedBytes)));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof RpcError && REFUSALS.includes(e.kind)) out.notice(message);
      else out.errorBar(ERR_KEY, S.clearFailed(message));
    } finally {
      button.disabled = false;
    }
  };
  button.addEventListener("click", () => void clear());

  return () => section.remove();
}
