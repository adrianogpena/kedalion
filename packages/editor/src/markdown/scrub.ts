import { FORBIDDEN_ATTRS, FORBIDDEN_TAGS, imageSource, linkKind } from "./policy";

export const BLOCKED_ATTR = "data-md-blocked";
export const SVG_ATTR = "data-md-svg";

/** Removed with their content, on top of the spec's list: nothing here may run or load by itself. */
const DROPPED = new Set<string>([...FORBIDDEN_TAGS, "script", "svg", "math", "template", "link", "meta", "base", "frame", "frameset", "applet", "noscript", "dialog"]);
const URL_ATTRS = ["href", "src", "srcset", "action", "poster", "data", "xlink:href"];

/**
 * The second line of defence after DOMPurify, applying the rules of the spec by itself: forbidden tags and attributes,
 * `on*` handlers, link kinds and the image rule. It does not depend on how well the DOM implementation supports DOMPurify.
 */
export function scrubFragment(root: DocumentFragment | HTMLElement, rawUrl: ((path: string) => string) | undefined, blockedLabel: string): void {
  for (const node of [...root.querySelectorAll("*")]) {
    if (!node.isConnected && !root.contains(node)) continue;
    const tag = node.tagName.toLowerCase();
    if (DROPPED.has(tag)) {
      node.remove();
      continue;
    }
    for (const attr of [...node.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || (FORBIDDEN_ATTRS as readonly string[]).includes(name)) node.removeAttribute(attr.name);
      else if (tag !== "a" && tag !== "img" && URL_ATTRS.includes(name)) node.removeAttribute(attr.name);
    }
    if (tag === "a") {
      node.removeAttribute("target");
      node.removeAttribute("rel");
      node.removeAttribute("data-md-link");
      const href = node.getAttribute("href");
      if (href === null) continue;
      const kind = linkKind(href);
      if (!kind) {
        node.removeAttribute("href");
        continue;
      }
      node.setAttribute("data-md-link", kind);
      if (kind === "external") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    } else if (tag === "img") {
      node.removeAttribute("srcset");
      node.removeAttribute(BLOCKED_ATTR);
      node.removeAttribute(SVG_ATTR);
      const src = node.getAttribute("src") ?? "";
      const image = imageSource(src);
      if (image.kind === "data") continue;
      if (image.kind === "project" && rawUrl) {
        const url = rawUrl(image.path);
        if (/\.svg$/i.test(image.path)) {
          node.removeAttribute("src");
          node.setAttribute(SVG_ATTR, url);
        } else node.setAttribute("src", url);
        continue;
      }
      const span = document.createElement("span");
      span.className = "md-img-blocked";
      span.title = src;
      span.textContent = blockedLabel;
      node.replaceWith(span);
    }
  }
}
