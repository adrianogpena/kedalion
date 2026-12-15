import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { icon } from "../ops/dom";
import { button, h, pad2 } from "../feeds/dom";
import { DEFAULT_FOCUS, deps, type FocusState } from "./clock";

export const PRESETS = [5, 15, 25, 50] as const;
export const TICK_MS = 500;

export const clockText = (sec: number): string => `${pad2(Math.floor(sec / 60))}:${pad2(sec % 60)}`;

/** Seconds left of a state at `now`. */
export const secondsLeft = (s: FocusState, now: number): number => (s.endsAt === null ? s.left : Math.max(0, Math.ceil((s.endsAt - now) / 1000)));

/** Cleans a stored state; a stored end in the past becomes a stopped 0 (no late toast). */
export function restoreFocus(raw: Partial<FocusState> | undefined, now: number): FocusState {
  const total = typeof raw?.total === "number" && raw.total > 0 ? Math.round(raw.total) : DEFAULT_FOCUS.total;
  const left = typeof raw?.left === "number" && raw.left >= 0 ? Math.min(total, Math.round(raw.left)) : total;
  const endsAt = typeof raw?.endsAt === "number" ? raw.endsAt : null;
  if (endsAt !== null && endsAt <= now) return { total, left: 0, endsAt: null };
  return { total, left, endsAt };
}

export const focusPanel: PanelRenderer = {
  kind: "focus-timer",
  mount(body, ctx) {
    let state: FocusState = { ...DEFAULT_FOCUS };
    let gone = false;
    const read = h("b", { class: "fd-readout", "data-ft-read": "" });
    const presets = h("div", { class: "fd-chips" });
    const controls = h("div", { class: "fd-chips" });
    body.replaceChildren(h("div", { class: "fd-clock" }, read, presets, controls, h("small", { class: "fd-faint" }, S.focusNote)));

    const persist = (): void => void deps.saveFocus(state).catch(() => {});
    const set = (next: FocusState): void => {
      state = next;
      persist();
      draw();
    };

    function draw(): void {
      const left = secondsLeft(state, deps.now());
      read.textContent = clockText(left);
      presets.replaceChildren(
        ...PRESETS.map((m) => {
          const b = button(S.focusPreset(m), () => set({ total: m * 60, left: m * 60, endsAt: null }));
          b.setAttribute("data-act", "ft-preset");
          if (state.total === m * 60) b.setAttribute("data-variant", "primary");
          return b;
        }),
      );
      const start = (): void => {
        const from = state.left > 0 ? state.left : state.total;
        set({ ...state, left: from, endsAt: deps.now() + from * 1000 });
      };
      const buttons: HTMLElement[] = [];
      if (state.endsAt !== null) {
        const stop = button(S.focusStop, () => set({ ...state, left: secondsLeft(state, deps.now()), endsAt: null }));
        stop.setAttribute("data-act", "ft-stop");
        buttons.push(stop);
      } else {
        const go = button(left > 0 && left < state.total ? S.focusResume : S.focusStart, start, { primary: true });
        go.setAttribute("data-act", "ft-start");
        go.prepend(icon("play"));
        buttons.push(go);
      }
      if (left < state.total) {
        const reset = button(S.focusReset, () => set({ ...state, left: state.total, endsAt: null }));
        reset.setAttribute("data-act", "ft-reset");
        buttons.push(reset);
      }
      controls.replaceChildren(...buttons);
    }

    function tick(): void {
      if (state.endsAt === null) return;
      const left = secondsLeft(state, deps.now());
      read.textContent = clockText(left);
      if (left > 0) return;
      set({ total: state.total, left: 0, endsAt: null });
      void ctx.act("done", {}, "focus-timer").catch(() => {});
    }

    draw();
    void deps
      .loadFocus()
      .then((raw) => {
        if (gone) return;
        state = restoreFocus(raw, deps.now());
        if (raw && state.endsAt === null && raw.endsAt != null) persist();
        draw();
      })
      .catch(() => {});
    const timer = deps.setInterval(tick, TICK_MS);

    return {
      update() {},
      destroy() {
        gone = true;
        deps.clearInterval(timer);
        body.replaceChildren();
      },
    };
  },
};
