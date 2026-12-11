import createDOMPurify from "dompurify";
import { marked } from "marked";
import { highlightInto } from "./highlight";
import { resolveLanguage } from "./languages";
import { frontmatter, frontmatterEntries, frontmatterTable } from "./markdown/frontmatter";
import { isDarkTheme, renderMermaid } from "./markdown/mermaid";
import { FORBIDDEN_ATTRS, FORBIDDEN_TAGS, linkKind } from "./markdown/policy";
import { SVG_ATTR, scrubFragment } from "./markdown/scrub";
import { CLICK_OFFSET, findAnchor, type Heading, headingSlugs } from "./markdown/toc";
import { VIEWER_HIGHLIGHT_LIMIT } from "./viewer";

export { frontmatter, frontmatterEntries, frontmatterTable } from "./markdown/frontmatter";
export { isDarkTheme, mermaidCacheKey, renderMermaid } from "./markdown/mermaid";
export { FORBIDDEN_ATTRS, FORBIDDEN_TAGS, imageSource, type ImageSource, linkKind, type LinkKind } from "./markdown/policy";
export {
  activeHeading,
  CLICK_OFFSET,
  filterHeadings,
  findAnchor,
  type Heading,
  headingSlugs,
  slugify,
  SPY_OFFSET,
  TICK_WIDTHS,
  tickWidth,
} from "./markdown/toc";

export interface MarkdownConfig {
  text: string;
  /** Maps a project-relative image path (decoded) to a same-origin URL. */
  rawUrl(path: string): string;
  /** Called for an `http(s)` link or a relative project path; `#anchor` links scroll inside the view. */
  onLink(href: string): void;
  /** `explorer.markdown.mermaid`: draw ```mermaid blocks as diagrams. */
  mermaid: boolean;
  /** Label of the placeholder that replaces a blocked image. */
  blockedLabel?: string;
}

export interface MarkdownView {
  headings: Heading[];
  scrollTo(slug: string): boolean;
  destroy(): void;
}

const SVG_PATH = SVG_ATTR;

type Purifier = ReturnType<typeof createDOMPurify>;
let cached: { win: unknown; purify: Purifier } | undefined;

/** One DOMPurify per window (the default instance is bound at import time, before a test DOM exists). */
function purifier(): Purifier {
  if (cached?.win !== window) cached = { win: window, purify: createDOMPurify(window as never) };
  return cached.purify;
}

/** HTML to a sanitized fragment under the rules of the explorer spec: DOMPurify, then `scrubFragment`. Needs a DOM. */
export function sanitizeHtml(raw: string, rawUrl?: (path: string) => string, blockedLabel = "Image blocked"): DocumentFragment {
  // The wrapper keeps the first block of `raw` out of the first-node slot, which some DOM implementations (happy-dom) mishandle; it is removed again below.
  const wrapped = purifier().sanitize(`<div data-md-root>${raw}</div>`, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["data-md-root"],
    FORBID_TAGS: [...FORBIDDEN_TAGS],
    FORBID_ATTR: [...FORBIDDEN_ATTRS],
    RETURN_DOM_FRAGMENT: true,
  }) as DocumentFragment | null;
  const fragment = document.createDocumentFragment();
  if (wrapped) {
    const root = wrapped.firstElementChild;
    const nodes = root?.hasAttribute("data-md-root") && wrapped.childNodes.length === 1 ? [...root.childNodes] : [...wrapped.childNodes];
    fragment.append(...nodes);
  }
  scrubFragment(fragment, rawUrl, blockedLabel);
  return fragment;
}

/** Renders Markdown (GFM, sanitized) into `el`. Code is highlighted up to 20,000 chars; mermaid is drawn lazily when enabled. */
export function renderMarkdown(el: HTMLElement, config: MarkdownConfig): MarkdownView {
  let gone = false;
  const blobs: string[] = [];
  const diagrams = new Map<HTMLElement, { source: string; token: number }>();
  const cancels: (() => void)[] = [];

  let md = config.text;
  const fm = frontmatter(md);
  const entries = fm ? frontmatterEntries(fm.yaml) : null;
  if (fm) md = (entries ? "" : `~~~~yaml\n${fm.yaml}\n~~~~\n`) + md.slice(fm.length);
  const fragment = sanitizeHtml(marked.parse(md, { gfm: true, async: false }) as string, config.rawUrl, config.blockedLabel);

  const headingEls = [...fragment.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")];
  const texts = headingEls.map((h) => (h.textContent ?? "").trim());
  const slugs = headingSlugs(texts);
  const headings: Heading[] = headingEls.map((h, i) => {
    h.setAttribute("data-anchor", slugs[i]!);
    h.style.scrollMarginTop = `${CLICK_OFFSET}px`;
    return { level: Number(h.tagName.slice(1)), text: texts[i]!, slug: slugs[i]! };
  });

  const draw = (box: HTMLElement) => {
    const entry = diagrams.get(box);
    if (!entry) return;
    const token = ++entry.token;
    box.classList.add("md-mermaid-pending");
    void renderMermaid(entry.source, isDarkTheme()).then((r) => {
      if (gone || entry.token !== token) return;
      box.classList.remove("md-mermaid-pending", "md-mermaid-error");
      if ("svg" in r) {
        box.innerHTML = r.svg;
        return;
      }
      box.classList.add("md-mermaid-error");
      const message = document.createElement("div");
      message.className = "md-mermaid-error-message";
      message.textContent = r.error;
      const pre = document.createElement("pre");
      pre.textContent = entry.source;
      box.replaceChildren(message, pre);
    });
  };

  for (const code of fragment.querySelectorAll<HTMLElement>("pre > code")) {
    const lang = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1];
    const source = code.textContent ?? "";
    const pre = code.parentElement!;
    if (config.mermaid && lang?.toLowerCase() === "mermaid" && source.trim()) {
      const box = document.createElement("div");
      box.className = "md-mermaid";
      pre.replaceWith(box);
      diagrams.set(box, { source, token: 0 });
    } else if (lang && source.length <= VIEWER_HIGHLIGHT_LIMIT && resolveLanguage(lang)) {
      cancels.push(highlightInto(code, source, lang));
    }
  }

  const box = document.createElement("div");
  box.className = "md";
  if (entries) box.append(frontmatterTable(entries));
  box.append(fragment);
  el.replaceChildren(box);

  for (const img of box.querySelectorAll<HTMLImageElement>(`img[${SVG_PATH}]`)) {
    const url = img.getAttribute(SVG_PATH)!;
    img.classList.add("md-img-loading");
    void fetch(url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((blob) => {
        if (gone) return;
        const objectUrl = URL.createObjectURL(new Blob([blob], { type: "image/svg+xml" }));
        blobs.push(objectUrl);
        img.src = objectUrl;
        img.classList.remove("md-img-loading");
      })
      .catch(() => {
        if (!gone) img.classList.add("md-img-error");
      });
  }

  const scrollTo = (slug: string): boolean => {
    const target = headings.find((h) => h.slug === slug);
    const node = target && headingEls[headings.indexOf(target)];
    if (!node) return false;
    node.scrollIntoView?.({ block: "start" });
    return true;
  };

  const onClick = (e: Event) => {
    const link = (e.target as Element | null)?.closest?.("a[href]");
    if (!link || !box.contains(link)) return;
    e.preventDefault();
    const href = link.getAttribute("href") ?? "";
    const kind = linkKind(href);
    if (kind === "anchor") {
      const heading = findAnchor(headings, href);
      if (heading) scrollTo(heading.slug);
    } else if (kind) config.onLink(href);
  };
  box.addEventListener("click", onClick);

  let observer: MutationObserver | undefined;
  if (diagrams.size) {
    for (const b of diagrams.keys()) draw(b);
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        for (const b of diagrams.keys()) draw(b);
      });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }
  }

  return {
    headings,
    scrollTo,
    destroy() {
      gone = true;
      observer?.disconnect();
      box.removeEventListener("click", onClick);
      for (const cancel of cancels) cancel();
      for (const url of blobs) URL.revokeObjectURL(url);
      blobs.length = 0;
      box.remove();
    },
  };
}
