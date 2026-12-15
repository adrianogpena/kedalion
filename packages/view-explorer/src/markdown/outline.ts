/** The outline rail: a tick per heading, following the scroll box (explorer.md, Markdown). */
import { activeHeading, CLICK_OFFSET, type Heading, SPY_OFFSET, tickWidth } from "../../../editor/src/markdown/toc";
import { explorerMarkdownStrings as S } from "@kedalion/strings";

export interface OutlineHeading extends Heading {
  el: HTMLElement;
}

export interface Outline {
  el: HTMLElement;
  set(headings: readonly OutlineHeading[]): void;
  /** Marks the heading being read. */
  spy(): void;
}

export function createOutline(scroll: HTMLElement): Outline {
  const el = scroll.ownerDocument.createElement("nav");
  el.className = "ex-toc";
  el.setAttribute("aria-label", S.outline);
  let headings: readonly OutlineHeading[] = [];
  const offset = (h: OutlineHeading) => h.el.getBoundingClientRect().top - scroll.getBoundingClientRect().top;

  function spy(): void {
    const atBottom = scroll.scrollHeight > scroll.clientHeight && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1;
    const active = activeHeading(headings.map(offset), SPY_OFFSET, atBottom);
    [...el.children].forEach((tick, i) => tick.setAttribute("aria-current", String(i === active)));
  }

  el.addEventListener("click", (e) => {
    const i = [...el.children].indexOf((e.target as Element).closest("button")!);
    const heading = headings[i];
    if (heading) scroll.scrollTo({ top: scroll.scrollTop + offset(heading) - CLICK_OFFSET, behavior: "smooth" });
  });
  scroll.addEventListener("scroll", spy, { passive: true });

  return {
    el,
    spy,
    set(next) {
      headings = next;
      el.replaceChildren(
        ...next.map((h) => {
          const tick = scroll.ownerDocument.createElement("button");
          tick.type = "button";
          tick.style.inlineSize = `${tickWidth(h.level)}px`;
          tick.title = h.text;
          tick.setAttribute("aria-label", h.text);
          return tick;
        }),
      );
      spy();
    },
  };
}
