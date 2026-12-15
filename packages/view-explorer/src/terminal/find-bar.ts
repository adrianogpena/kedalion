/** The find bar of a terminal tab. */
import { html } from "@kedalion/nocturne/escaping.js";
import type { TerminalHandle } from "../../../xterm/src";
import { icon } from "../sidebar/picker";
import { explorerTerminalTabStrings as S } from "@kedalion/strings";

export interface FindBar {
  open(): void;
  close(): void;
}

/** Fills `bar`, a hidden element. `handle` gives the terminal of the moment: a restart makes a new one. */
export function createFindBar(bar: HTMLElement, handle: () => TerminalHandle): FindBar {
  const button = (act: string, name: string, label: string) =>
    html`<button class="nc-btn" data-size="sm" data-variant="quiet" data-icon type="button" data-act="${act}" title="${label}" aria-label="${label}">${icon(name)}</button>`;
  const toggle = (act: string, text: string, label: string) =>
    html`<button class="nc-chip" type="button" data-act="${act}" aria-pressed="false" title="${label}" aria-label="${label}">${text}</button>`;
  bar.innerHTML = String(
    html`<input class="nc-input" type="search" placeholder="${S.find}" aria-label="${S.find}" autocomplete="off" spellcheck="false"><small role="status"></small>${toggle("case", "Aa", S.matchCase)}${toggle("regex", ".*", S.regex)}${button("prev", "chevron-up", S.previous)}${button("next", "chevron-down", S.next)}${button("close", "x", S.closeFind)}`,
  );
  const input = bar.querySelector("input")!;
  const status = bar.querySelector("small")!;
  const pressed = (act: string) => bar.querySelector(`[data-act="${act}"]`)!.getAttribute("aria-pressed") === "true";

  function run(backwards = false): void {
    status.textContent = "";
    if (!input.value) return handle().clearFind();
    handle().onFindResults(({ index, count }) => {
      status.textContent = count ? S.position(index + 1, count) : S.noMatch;
    });
    handle().find(input.value, { caseSensitive: pressed("case"), regex: pressed("regex"), backwards });
  }

  function close(): void {
    if (bar.hidden) return;
    bar.hidden = true;
    status.textContent = "";
    handle().clearFind();
    handle().focus();
  }

  input.addEventListener("input", () => run());
  bar.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("[data-act]");
    const act = button?.dataset.act;
    if (act === "close") close();
    else if (act === "prev" || act === "next") run(act === "prev");
    else if (button) {
      button.setAttribute("aria-pressed", String(!pressed(act!)));
      // A changed option is a new search.
      handle().clearFind();
      run();
    }
  });
  bar.addEventListener("keydown", (e) => {
    const again = e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "f";
    if (e.key === "Escape") close();
    else if (e.key === "Enter" && e.target === input) run(e.shiftKey);
    else if (again) input.select();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  return {
    open() {
      bar.hidden = false;
      input.focus();
      input.select();
      if (input.value) run();
    },
    close,
  };
}
