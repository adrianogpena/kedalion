import { html, raw } from "@kedalion/nocturne/escaping.js";
import { schema } from "../core/config";
import { registerSettingsPage } from "../core/registry";
import { rpc, type RouteShape } from "../core/rpc";
import { notify } from "../core/services";
import { registerRowExtras, type CustomContext, type RowExtra } from "../settings/row-extras";
import { uiSettingsPagesStrings as P } from "@kedalion/strings";
import { mountAbout } from "./about";
import { registerDataPages } from "./data";
import { info, loadInfo, messageOf, openFolder } from "./info";
import { mountKeybindings } from "./keybindings";

export { mountKeybindings } from "./keybindings";
export { createRecorder } from "./recorder";
export type { Recorder } from "./recorder";
export { mountAbout } from "./about";
export { registerDataPages } from "./data";

type OpenConfigDef = RouteShape & {
  id: "config.openFile";
  input: { _zod: { input: Record<string, never> } };
  output: { _zod: { output: { ok: true } } };
};

const ERR_KEY = "settings.general";
const ZOOMS = [50, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300];

export function nightShiftReason(depth: unknown): string {
  return depth === "paper" ? P.nightShiftBlocked : "";
}

function nightShiftControl(host: HTMLElement, ctx: CustomContext): void {
  const on = ctx.value === true;
  const why = nightShiftReason(ctx.get("appearance.depth"));
  const blocked = why !== "" && !on;
  host.innerHTML = String(
    html`<input type="checkbox" role="switch" class="nc-setrow-ctl" id="in-${ctx.key}" data-ns aria-describedby="sp-ns-why" ${on ? raw("checked") : ""} ${blocked ? raw("disabled") : ""}>${blocked ? html`<span class="sp-warn" id="sp-ns-why">${why}</span>` : ""}`,
  );
  host.querySelector<HTMLInputElement>("[data-ns]")?.addEventListener("change", (e) => {
    void ctx.save((e.target as HTMLInputElement).checked);
  });
}

export function zoomOptions(value: unknown): number[] {
  const pct = Math.round(Number(value) * 100);
  return Number.isFinite(pct) && !ZOOMS.includes(pct) ? [...ZOOMS, pct].sort((a, b) => a - b) : ZOOMS;
}

function zoomControl(host: HTMLElement, ctx: CustomContext): void {
  const pct = Math.round(Number(ctx.value) * 100);
  host.innerHTML = String(
    html`<span class="nc-input-wrap" data-end><select class="nc-input" id="in-${ctx.key}" data-zoom aria-label="${ctx.key}">${zoomOptions(ctx.value).map((z) => html`<option value="${z}" ${z === pct ? raw("selected") : ""}>${P.zoomPercent(z)}</option>`)}</select><svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg></span>`,
  );
  host.querySelector<HTMLSelectElement>("[data-zoom]")?.addEventListener("change", (e) => {
    void ctx.save(Number((e.target as HTMLSelectElement).value) / 100);
  });
}

export function generalExtras(): Record<string, RowExtra> {
  const D = P.desc;
  return {
    "general.startScreen": { kind: "select", description: D.startScreen, optionLabels: P.optionLabels.startScreen },
    "general.port": {
      description: D.port,
      overridden: (value) => {
        const listening = info.get()?.port;
        return listening !== undefined && typeof value === "number" && listening !== value;
      },
    },
    "general.logLevel": { kind: "select", description: D.logLevel },
    "keyboard.chordTimeout": { page: "general", description: D.chordTimeout, rangeLabel: "500 to 10000 ms" },
    "appearance.depth": {
      description: D.depth,
      kind: "segmented",
      blocked: (choice, get) => (choice === "paper" && get("appearance.nightShift") === true ? P.paperBlocked : undefined),
    },
    "appearance.nightShift": { description: D.nightShift, kind: "custom", custom: nightShiftControl },
    "appearance.density": { description: D.density, kind: "segmented" },
    "appearance.menuLabels": { description: D.menuLabels },
    "appearance.reduceMotion": { description: D.reduceMotion, kind: "segmented", optionLabels: P.optionLabels.reduceMotion },
    "appearance.zoom": {
      description: D.zoom,
      kind: "custom",
      custom: zoomControl,
      when: () => info.get()?.platform === "win32",
    },
  };
}

function mountGeneral(host: HTMLElement): () => void {
  host.innerHTML = String(
    html`<p class="st-intro" id="sp-firstrun">${P.firstRun}</p>
      <div class="nc-setrows sp-tools"><div class="sp-bar"><button class="nc-btn" type="button" data-act="open-config">${P.openConfig}</button><button class="nc-btn" type="button" data-act="open-logs">${P.openLogs}</button><small class="sp-faint">${P.openConfigHint}</small></div></div>
      <div id="sp-keys"></div>`,
  );
  const stopKeys = mountKeybindings(host.querySelector("#sp-keys") as HTMLElement);
  const fail = (what: string, e: unknown): void => notify.errorBar(ERR_KEY, P.openFailed(what, messageOf(e)));
  const onClick = (ev: Event): void => {
    const a = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
    if (!a) return;
    if (a.dataset.act === "open-config") {
      notify.errorBar(ERR_KEY, undefined);
      void rpc<OpenConfigDef>("config.openFile", {}).catch((e) => fail(P.whatConfig, e));
    } else if (a.dataset.act === "open-logs") {
      notify.errorBar(ERR_KEY, undefined);
      void openFolder("logs").catch((e) => fail(P.whatLogs, e));
    }
  };
  host.addEventListener("click", onClick);
  return () => {
    host.removeEventListener("click", onClick);
    stopKeys();
    notify.errorBar(ERR_KEY, undefined);
    host.innerHTML = "";
  };
}

/** Registers the General, Appearance and About pages and their row metadata; returns the cleanup. */
export function registerGeneralPages(): () => void {
  const offs = [
    registerRowExtras(generalExtras()),
    registerSettingsPage({ id: "general", title: P.generalTitle, mount: mountGeneral }),
    registerSettingsPage({ id: "appearance", title: P.appearanceTitle, parent: "general" }),
    registerDataPages(),
    registerSettingsPage({ id: "about", title: P.aboutTitle, mount: mountAbout }),
  ];
  void loadInfo().then((i) => {
    if (i) schema.set({ groups: [...schema.get().groups] });
  });
  return () => {
    for (const o of offs) o();
  };
}
