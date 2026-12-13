import type { BrowserEmulation } from "@kedalion/contract/browser";
import { RpcError } from "../../../../ui/src/core/rpc";
import { effect } from "../../../../ui/src/core/signal";
import "../../css/devtools-device.css";
import { deviceStrings as S } from "../../strings/devtools-device";
import { DEVICE_PRESETS } from "../presets";
import type { MountPane } from "../types";

const SIZE = { min: 1, max: 10000 };
const DPR = { min: 1, max: 10 };

/** Empty or not a number is left out; a number out of range is clamped. */
function num(text: string, range: { min: number; max: number }): number | undefined {
  const n = Number(text);
  return text.trim() && Number.isFinite(n) ? Math.min(range.max, Math.max(range.min, n)) : undefined;
}

const isEmulating = (e: BrowserEmulation): boolean => Object.values(e).some((v) => v !== undefined && v !== "" && v !== false);

export const mountDevice: MountPane = (el, dt) => {
  const ctx = dt.browser;
  const options = DEVICE_PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join("");
  el.innerHTML =
    `<form class="br-dt-device-form" novalidate>` +
    `<label>${S.preset}<select class="nc-input" name="preset"><option value="">${S.none}</option>${options}</select></label>` +
    `<div class="br-dt-device-row"><label>${S.width}<input class="nc-input" name="width" type="text" inputmode="numeric"></label>` +
    `<label>${S.height}<input class="nc-input" name="height" type="text" inputmode="numeric"></label></div>` +
    `<div class="br-dt-device-row"><label>${S.dpr}<input class="nc-input" name="dpr" type="text" inputmode="decimal"></label>` +
    `<label class="nc-check"><input type="checkbox" name="mobile">${S.mobile}</label></div>` +
    `<label>${S.userAgent}<input class="nc-input" name="userAgent" spellcheck="false" maxlength="1000"></label>` +
    `<div class="br-dt-device-row"><label>${S.locale}<input class="nc-input" name="locale" spellcheck="false" maxlength="60" placeholder="${S.localePlaceholder}"></label>` +
    `<label>${S.timezone}<input class="nc-input" name="timezone" spellcheck="false" maxlength="100" placeholder="${S.timezonePlaceholder}"></label></div>` +
    `<small class="br-dt-device-net" hidden></small>` +
    `<div class="br-dt-device-act"><button class="nc-btn" data-size="sm" type="button" data-reset>${S.reset}</button>` +
    `<button class="nc-btn" data-size="sm" data-variant="primary" type="submit">${S.apply}</button></div></form>`;

  const form = el.querySelector("form")!;
  const net = form.querySelector<HTMLElement>(".br-dt-device-net")!;
  const applyButton = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const resetButton = form.querySelector<HTMLButtonElement>("[data-reset]")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name=${name}]`)!;

  let tab: string | undefined;
  let current: BrowserEmulation = {};
  let dirty = false;
  let disposed = false;

  const fill = (e: BrowserEmulation) => {
    field("preset").value = DEVICE_PRESETS.some((p) => p.id === e.preset) ? e.preset! : "";
    field("width").value = e.width ? String(e.width) : "";
    field("height").value = e.height ? String(e.height) : "";
    field("dpr").value = e.dpr ? String(e.dpr) : "";
    field("mobile").checked = !!e.mobile;
    field("userAgent").value = e.userAgent ?? "";
    field("locale").value = e.locale ?? "";
    field("timezone").value = e.timezone ?? "";
  };

  const paint = () => {
    applyButton.disabled = tab === undefined;
    resetButton.disabled = tab === undefined || (!dirty && !isEmulating(current));
    net.hidden = !current.network && !current.cacheDisabled;
    net.textContent = net.hidden ? "" : S.network(current.network ?? S.online, !!current.cacheDisabled);
  };

  const read = (): BrowserEmulation => {
    const width = num(field("width").value, SIZE);
    const height = num(field("height").value, SIZE);
    const out: BrowserEmulation = {};
    if (width !== undefined && height !== undefined) {
      out.width = Math.round(width);
      out.height = Math.round(height);
      out.dpr = num(field("dpr").value, DPR) ?? 1;
      out.mobile = field("mobile").checked;
      const preset = DEVICE_PRESETS.find((p) => p.id === field("preset").value);
      if (preset && preset.width === out.width && preset.height === out.height) out.preset = preset.id;
    }
    for (const key of ["userAgent", "locale", "timezone"] as const) {
      const value = field(key).value.trim();
      if (value) out[key] = value;
    }
    return out;
  };

  const send = async (emulation: BrowserEmulation | null, done: string) => {
    const at = tab;
    if (at === undefined) return;
    try {
      const reply = await ctx.call("emulation.set", { tab: at, emulation });
      if (disposed) return;
      ctx.error(undefined);
      ctx.notice(done);
      if (at !== tab) return;
      dirty = false;
      current = reply.emulation ?? {};
      fill(current);
      paint();
    } catch (e) {
      if (disposed) return;
      if (e instanceof RpcError && e.kind !== "internal") ctx.notice(e.message || S.failed);
      else ctx.error(e instanceof Error && e.message ? e.message : S.failed);
    }
  };

  const edited = (e: Event) => {
    dirty = true;
    if ((e.target as HTMLInputElement).name === "preset") {
      const p = DEVICE_PRESETS.find((x) => x.id === field("preset").value);
      field("width").value = p ? String(p.width) : "";
      field("height").value = p ? String(p.height) : "";
      field("dpr").value = p ? String(p.dpr) : "";
      field("mobile").checked = !!p?.mobile;
      field("userAgent").value = p?.userAgent ?? "";
    }
    paint();
  };
  form.addEventListener("input", edited);
  form.addEventListener("change", edited);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void send(read(), S.applied);
  });
  resetButton.addEventListener("click", () => void send(null, S.cleared));

  const stop = effect(() => {
    const id = ctx.store.activeId.get();
    const live = (id === undefined ? undefined : ctx.store.emulation.get().get(id)) ?? {};
    if (id !== tab) {
      tab = id;
      dirty = false;
    }
    current = live;
    if (!dirty) fill(current);
    paint();
  });

  return () => {
    disposed = true;
    stop();
    el.replaceChildren();
  };
};
