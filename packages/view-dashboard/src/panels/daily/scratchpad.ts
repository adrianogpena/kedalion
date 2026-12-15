import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { h, isObj } from "../feeds/dom";
import { deps } from "./clock";

export const SCRATCH_MAX = 20000;
export const SCRATCH_DEBOUNCE_MS = 800;

export const scratchpadPanel: PanelRenderer = {
  kind: "scratchpad",
  mount(body, ctx) {
    const area = h("textarea", { class: "nc-input fd-edit", "aria-label": S.scratchLabel, maxlength: SCRATCH_MAX });
    const status = h("span", {}, S.scratchIdle);
    const count = h("span", { class: "fd-end" }, S.scratchCount(0, SCRATCH_MAX));
    body.replaceChildren(h("div", { class: "fd-scratch" }, area, h("div", { class: "fd-foot" }, status, count)));

    let timer: unknown;
    let dirty = false;
    let saving = false;
    let again = false;
    const updateCount = (): void => void (count.textContent = S.scratchCount(area.value.length, SCRATCH_MAX));

    async function save(): Promise<void> {
      if (timer !== undefined) deps.clearTimeout(timer);
      timer = undefined;
      if (!dirty) return;
      if (saving) {
        again = true;
        return;
      }
      saving = true;
      dirty = false;
      status.textContent = S.scratchSaving;
      try {
        await ctx.act("save", { text: area.value });
        status.textContent = dirty ? S.scratchIdle : S.scratchSaved;
      } catch {
        dirty = true;
        status.textContent = S.scratchFailed;
      }
      saving = false;
      if (again) {
        again = false;
        void save();
      }
    }

    area.addEventListener("input", () => {
      dirty = true;
      updateCount();
      status.textContent = S.scratchIdle;
      if (timer !== undefined) deps.clearTimeout(timer);
      timer = deps.setTimeout(() => void save(), SCRATCH_DEBOUNCE_MS);
    });
    area.addEventListener("blur", () => void save());

    return {
      update(data) {
        if (dirty || !isObj(data) || typeof data.text !== "string" || data.text === area.value) return;
        area.value = data.text;
        updateCount();
      },
      destroy() {
        void save();
        body.replaceChildren();
      },
    };
  },
};
