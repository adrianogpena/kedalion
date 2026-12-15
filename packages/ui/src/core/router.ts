import { signal, type Signal } from "./signal";

export type Route = { view: string; params: URLSearchParams };

function parse(hash: string): Route {
  let rest = hash.startsWith("#") ? hash.slice(1) : hash;
  if (rest.startsWith("/")) rest = rest.slice(1);
  const q = rest.indexOf("?");
  const params = new URLSearchParams(q >= 0 ? rest.slice(q + 1) : "");
  const path = (q >= 0 ? rest.slice(0, q) : rest).split("/").filter(Boolean).map(decodeURIComponent);
  if (path[0] === "popout" && path[1]) return { view: path[1], params };
  if (path[0] === "keys") {
    params.set("page", "general");
    return { view: "settings", params };
  }
  if (path[0] === "settings") {
    if (path[1]) params.set("page", path[1] === "keybindings" ? "general" : path[1]);
    return { view: "settings", params };
  }
  return { view: path[0] ?? "", params };
}

function isPopout(): boolean {
  return /^#\/popout\//.test(globalThis.location?.hash ?? "");
}

function format(view: string, params: URLSearchParams): string {
  const p = new URLSearchParams(params);
  let path = `/${encodeURIComponent(view)}`;
  if (view === "settings") {
    const page = p.get("page");
    if (page) {
      path = `/settings/${encodeURIComponent(page)}`;
      p.delete("page");
    }
  }
  if (isPopout()) path = `/popout${path}`;
  const qs = p.toString();
  return `#${path}${qs ? `?${qs}` : ""}`;
}

export const route: Signal<Route> = signal<Route>(parse(globalThis.location?.hash ?? ""));

function sync(): void {
  const next = parse(globalThis.location?.hash ?? "");
  const cur = route.get();
  if (cur.view === next.view && cur.params.toString() === next.params.toString()) return;
  route.set(next);
}

globalThis.addEventListener?.("hashchange", sync);

/** Navigates to `view`; settings pages go to `#/settings/<page>` (param `page`). */
export function go(view: string, params?: URLSearchParams | Record<string, string>): void {
  const p = params instanceof URLSearchParams ? params : new URLSearchParams(params ?? {});
  const hash = format(view, p);
  if (globalThis.location) globalThis.location.hash = hash;
  route.set({ view, params: new URLSearchParams(p) });
}
