import { setting } from "../core/config";
import { rpc, type RouteShape } from "../core/rpc";
import { notify } from "../core/services";
import { uiShellStrings as S } from "@kedalion/strings";
import { mountLinkMenu, type RoutableLink } from "./link-menu";

export const SCOPE_ATTR = "data-link-scope";

const DEFAULT_SCOPES: Record<string, string> = {
  "panel:tickets": "external",
  "panel:github-prs": "external",
  "panel:github-pr-query": "external",
  "panel:github-tracked": "external",
  "view:dashboard": "external",
};

const XLINK = "http://www.w3.org/1999/xlink";

/** The absolute http(s) URL of a link on another origin than the app, else undefined (`file:`, `mailto:`, same origin and anchors without href are left alone). */
export function routableUrl(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  let u: URL;
  try {
    u = new URL(href, globalThis.location.href);
  } catch {
    return undefined;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  if (u.origin === globalThis.location.origin) return undefined;
  return u.href;
}

function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `internal` or `external` for a link starting at `from`: the innermost scope with an entry wins, else `links.openIn`. */
export function resolveTarget(from: Element | null): "internal" | "external" {
  const stored = setting<unknown>("links.scopes");
  const scopes = isRec(stored) ? stored : DEFAULT_SCOPES;
  for (let n: Element | null = from; n; n = n.parentElement) {
    const key = n.getAttribute(SCOPE_ATTR);
    if (!key) continue;
    const v = scopes[key];
    if (v === "internal" || v === "external") return v;
  }
  return setting<unknown>("links.openIn") === "external" ? "external" : "internal";
}

export type LinkHooks = { internal(url: string): void };

function findLink(target: EventTarget | null): RoutableLink | undefined {
  const a = (target as Element | null)?.closest?.("a") ?? null;
  if (!a) return undefined;
  const url = routableUrl(a.getAttribute("href") ?? a.getAttributeNS(XLINK, "href"));
  return url ? { a, url } : undefined;
}

/** Window-wide link interception (capture phase), the link context menu and `window.open` routing. Returns the cleanup. */
export function mountLinks(hooks: LinkHooks): () => void {
  let lastTarget: Element | null = null;

  const external = (url: string): void => {
    void rpc<RouteShape>("link.openExternal", { url }).catch(() => {
      notify.errorBar("link", S.openExternalFailed);
    });
  };

  const route = (url: string, from: Element | null): void => {
    if (resolveTarget(from) === "internal") hooks.internal(url);
    else external(url);
  };

  const copy = (url: string): void => {
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(url))
      .then(
        () => notify.notice(S.linkCopied),
        () => notify.errorBar("link", S.linkCopyFailed),
      );
  };

  const offMenu = mountLinkMenu({
    find: findLink,
    entries: ({ a, url }) => [
      { label: S.linkOpen, run: () => route(url, a) },
      { label: S.linkOpenInternal, run: () => hooks.internal(url) },
      { label: S.linkOpenExternal, run: () => external(url) },
      { label: S.linkCopy, run: () => copy(url) },
    ],
  });

  const handle = (e: MouseEvent, button: number): void => {
    if (e.defaultPrevented || e.button !== button) return;
    const hit = findLink(e.target);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    route(hit.url, hit.a);
  };

  const onClick = (e: MouseEvent): void => handle(e, 0);
  const onAux = (e: MouseEvent): void => handle(e, 1);
  const track = (e: Event): void => {
    lastTarget = e.target instanceof Element ? e.target : null;
  };

  document.addEventListener("click", onClick, true);
  document.addEventListener("auxclick", onAux, true);
  document.addEventListener("pointerdown", track, true);
  document.addEventListener("keydown", track, true);

  const realOpen = window.open;
  window.open = ((url?: string | URL, ...rest: unknown[]) => {
    const abs = routableUrl(url === undefined ? undefined : String(url));
    if (abs) {
      route(abs, lastTarget);
      return null;
    }
    return (realOpen as (...a: unknown[]) => Window | null).call(window, url, ...rest);
  }) as typeof window.open;

  return () => {
    offMenu();
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("auxclick", onAux, true);
    document.removeEventListener("pointerdown", track, true);
    document.removeEventListener("keydown", track, true);
    window.open = realOpen;
  };
}
