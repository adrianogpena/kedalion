import { setting } from "../core/config";
import { registerCommand, views, type ViewDef } from "../core/registry";
import { go, route } from "../core/router";
import { rpc, type RouteShape } from "../core/rpc";
import { notify } from "../core/services";
import { signal } from "../core/signal";
import { onTopic, popout as socketPopout } from "../core/socket";
import { uiShellStrings as S } from "@kedalion/strings";
import { busyViews, mountAppearance, mountConnection, mountStatus, viewTitle } from "./chrome";
import { BRAND_ICON } from "./brand";
import { SCOPE_ATTR, mountLinks } from "./links";

export { viewTitle, titleText, viewOfSource, BUSY_AFTER_MS } from "./chrome";
export { routableUrl, resolveTarget, SCOPE_ATTR } from "./links";

const OVERLAYS = new Set(["settings", "keys"]);
const AGENTS_SECTIONS = new Set(["stopped", "trajectory", "usage"]);
const NS = "http://www.w3.org/2000/svg";

function icon(name: string): SVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "nc-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function toolButton(kind: string, name: string, label: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "nc-btn";
  b.setAttribute("data-sh", kind);
  b.setAttribute("data-icon", "");
  b.setAttribute("data-variant", "quiet");
  b.setAttribute("data-size", "sm");
  b.setAttribute("aria-label", label);
  b.title = label;
  b.append(icon(name));
  return b;
}

type WindowAction = "drag" | "minimize" | "maximize" | "close";

/** The native window's own controls; only present in a frameless Kedalion window, not in a plain browser tab. */
function nativeWindow(): ((action: WindowAction) => Promise<unknown>) | undefined {
  const fn = (window as unknown as { __kedalionWindow?: unknown }).__kedalionWindow;
  return typeof fn === "function" ? (fn as (action: WindowAction) => Promise<unknown>) : undefined;
}

const DRAG_BAND_PX = 44;
const DRAG_HOSTS = ".nc-rail-head,.nc-top,.nc-shead,.ag-head,.ag-sumhead,.br-strip,.db-head,.mk-head,.nc-tabstrip";
const NO_DRAG = "button,a,input,select,textarea,summary,[role=tab],[role=button],[contenteditable],[draggable=true],nc-tab";

/** Starts a window move (double click: maximize) from the empty parts of the top band, as a title bar does. */
function mountWindowDrag(root: HTMLElement, win: (action: WindowAction) => Promise<unknown>, anyTopBand = false): () => void {
  const hosts = anyTopBand ? `${DRAG_HOSTS},.nc-main` : DRAG_HOSTS;
  const inBand = (e: MouseEvent): boolean => {
    const t = e.target as Element | null;
    return e.clientY < DRAG_BAND_PX && !!t?.closest?.(hosts) && !t.closest(NO_DRAG);
  };
  const down = (e: MouseEvent): void => {
    if (e.button !== 0 || e.detail > 1 || !inBand(e)) return;
    e.preventDefault();
    void win("drag");
  };
  const dbl = (e: MouseEvent): void => {
    if (e.button === 0 && inBand(e)) void win("maximize");
  };
  root.addEventListener("mousedown", down);
  root.addEventListener("dblclick", dbl);
  return () => {
    root.removeEventListener("mousedown", down);
    root.removeEventListener("dblclick", dbl);
  };
}

/** Mounts the rail, the current view, pop-out handling, title, connection screens, link routing and `nav.*` commands. Returns the cleanup. */
export function mountShell(root: HTMLElement, opts: { popout?: string } = {}): () => void {
  const popout = opts.popout ?? socketPopout;
  const popped = signal<ReadonlySet<string>>(new Set());
  const offs: (() => void)[] = [];
  let shownId: string | undefined;
  let unmountView: (() => void) | undefined;

  const shell = document.createElement("div");
  shell.className = "nc-shell";
  if (popout !== undefined) shell.setAttribute("data-popout", "");
  const rail = document.createElement("aside");
  rail.className = "nc-rail";
  rail.setAttribute("aria-label", S.railLabel);
  const nav = document.createElement("nav");
  nav.className = "nc-nav";
  const list = document.createElement("ul");
  list.className = "nc-nav-list";
  nav.append(list);
  const head = document.createElement("div");
  head.className = "nc-rail-head";
  const brand = document.createElement("a");
  brand.className = "nc-brand";
  brand.href = "#/";
  brand.setAttribute("aria-label", S.brandHome);
  const mark = document.createElement("img");
  mark.className = "nc-brand-mark";
  mark.src = BRAND_ICON;
  mark.alt = "";
  const brandText = document.createElement("span");
  brandText.className = "nc-brand-text nc-rail-label";
  const brandName = document.createElement("b");
  brandName.textContent = S.appName;
  const brandTag = document.createElement("span");
  brandTag.textContent = S.brandTagline;
  brandText.append(brandName, brandTag);
  brand.append(mark, brandText);
  head.append(brand);
  rail.append(head, nav);
  const main = document.createElement("main");
  main.className = "nc-main";
  const host = document.createElement("div");
  host.className = "sh-view";
  main.append(host);
  if (popout === undefined) shell.append(rail);
  shell.append(main);
  root.append(shell);

  const free = (): ViewDef[] => views.get().filter((v) => !popped.get().has(v.id));
  const label = (id: string): string => views.get().find((v) => v.id === id)?.title ?? id;

  function startView(): string | undefined {
    const choice = setting<unknown>("general.startScreen");
    const f = free();
    if (typeof choice === "string" && f.some((v) => v.id === choice)) return choice;
    return f[0]?.id ?? views.get()[0]?.id;
  }

  function resolve(): string | undefined {
    const all = views.get();
    if (all.length === 0) return undefined;
    if (popout !== undefined) return all.some((v) => v.id === popout) ? popout : undefined;
    const r = route.get().view;
    if (OVERLAYS.has(r)) return shownId ?? startView();
    if (all.some((v) => v.id === r) && !popped.get().has(r)) return r;
    return startView();
  }

  function showView(id: string | undefined): void {
    if (id === shownId) return;
    unmountView?.();
    unmountView = undefined;
    host.replaceChildren();
    host.removeAttribute(SCOPE_ATTR);
    shownId = id;
    viewTitle.set(undefined);
    const def = id === undefined ? undefined : views.get().find((v) => v.id === id);
    if (!def) return;
    host.setAttribute(SCOPE_ATTR, `view:${def.id}`);
    try {
      unmountView = def.mount(host);
    } catch (e) {
      console.error(e);
    }
    renderRail();
    injectTools();
  }

  function sync(): void {
    const id = resolve();
    const r = route.get().view;
    if (popout === undefined && id !== undefined && !OVERLAYS.has(r) && r !== id) go(id);
    showView(id);
    // A bare `#/settings` or `#/keys` opens the overlay once: the hash goes back to the shown view, so a reload does not reopen it.
    if (popout === undefined && id !== undefined && /^#\/(settings|keys)(\?|$)/.test(location.hash)) {
      history.replaceState(null, "", `#/${encodeURIComponent(id)}`);
    }
  }

  async function popOutView(view: string): Promise<void> {
    await rpc<RouteShape>("window.popOut", { view, title: label(view) }).catch(() => {});
  }

  function popOutCurrent(): void {
    const id = shownId;
    if (!id) return;
    if (popout !== undefined) {
      void rpc("window.popIn", { view: popout }).catch(() => window.close());
      return;
    }
    if (!popped.get().has(id) && free().length <= 1) {
      notify.notice(S.lastView);
      return;
    }
    void popOutView(id);
  }

  function openSettings(): void {
    const id = shownId ?? "";
    if (popout !== undefined) go("settings", { page: AGENTS_SECTIONS.has(id) ? "agents" : id, onlyView: id });
    else go("settings", { page: "general" });
  }

  function renderRail(): void {
    list.replaceChildren();
    const current = shownId;
    const busy = busyViews.get();
    for (const v of views.get()) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = `#/${encodeURIComponent(v.id)}`;
      a.setAttribute("data-view", v.id);
      const isPopped = popped.get().has(v.id);
      a.title = isPopped ? S.poppedTooltip(v.title) : v.title;
      if (isPopped) a.classList.add("popped");
      if (v.id === current) a.setAttribute("aria-current", "page");
      if (busy.has(v.id)) a.setAttribute("aria-busy", "true");
      const text = document.createElement("span");
      text.className = "nc-rail-label";
      text.textContent = v.title;
      a.append(icon(v.icon), text);
      if (isPopped) {
        const mark = document.createElement("span");
        mark.className = "popped-mark";
        mark.append(icon("popout"));
        a.append(mark);
      }
      li.append(a);
      list.append(li);
    }
  }

  function injectTools(): void {
    const end = main.querySelector(".nc-top-end");
    if (!end || end.querySelector("[data-sh]")) return;
    const pop = toolButton("popout", popout !== undefined ? "popin" : "popout", popout !== undefined ? S.popIn : S.popOut);
    pop.addEventListener("click", popOutCurrent);
    const gear = toolButton("gear", "settings", S.settings);
    gear.addEventListener("click", openSettings);
    end.append(pop, gear);
    const win = nativeWindow();
    if (!win) return;
    for (const [kind, name, label, action] of [
      ["minimize", "minus", S.minimize, "minimize"],
      ["maximize", "maximize", S.maximize, "maximize"],
      ["close", "x", S.closeWindow, "close"],
    ] as const) {
      const b = toolButton(kind, name, label);
      b.addEventListener("click", () => void win(action));
      end.append(b);
    }
  }

  list.addEventListener("click", (e) => {
    const a = (e.target as Element).closest?.("a[data-view]");
    if (!a) return;
    e.preventDefault();
    const id = a.getAttribute("data-view") ?? "";
    if (popped.get().has(id)) void popOutView(id);
    else go(id);
  });

  const trackTop = (): void => {
    const top = main.querySelector<HTMLElement>(".nc-top");
    main.style.setProperty("--top-w", `${top?.offsetWidth ?? 0}px`);
  };
  const topResize = new ResizeObserver(trackTop);
  let watchedTop: Element | null = null;
  const watchTop = (): void => {
    const top = main.querySelector(".nc-top");
    if (top !== watchedTop) {
      if (watchedTop) topResize.unobserve(watchedTop);
      watchedTop = top;
      if (top) topResize.observe(top);
    }
    trackTop();
  };

  const toolObserver = new MutationObserver(() => {
    injectTools();
    watchTop();
  });
  toolObserver.observe(main, { childList: true, subtree: true });

  let unregister: (() => void)[] = [];
  function registerCommands(): void {
    for (const off of unregister) off();
    unregister = [];
    if (popout !== undefined) {
      unregister.push(registerCommand({ id: "window.popOut", title: S.popIn, scope: "global", keys: ["Ctrl+Alt+O"], run: popOutCurrent }));
      return;
    }
    unregister.push(registerCommand({ id: "window.popOut", title: S.popOutCommand, scope: "global", keys: ["Ctrl+Alt+O"], run: popOutCurrent }));
  }

  offs.push(
    onTopic("windows", (data) => {
      const next = new Set<string>();
      if (Array.isArray(data)) for (const w of data) if (w && typeof w === "object" && typeof (w as { view?: unknown }).view === "string") next.add((w as { view: string }).view);
      popped.set(next);
    }),
    onTopic("navigate", (data) => {
      const d = data as { window?: string; verb?: string; value?: string } | undefined;
      if (!d || d.window !== (popout ?? "main") || typeof d.value !== "string") return;
      if (d.verb === "explorer") go("explorer", { path: d.value });
      else if (d.verb === "session") go("agents", { session: d.value });
      else if (d.verb === "browser") go("browser", { url: d.value });
      else if (d.verb === "view") go(d.value);
      else if (d.verb === "focus") window.focus();
    }),
    popped.subscribe(() => {
      renderRail();
      sync();
    }),
    views.subscribe(() => {
      registerCommands();
      renderRail();
      sync();
    }),
    route.subscribe(() => {
      sync();
      renderRail();
    }),
    busyViews.subscribe(renderRail),
    mountStatus(popout),
    mountConnection(root),
    mountAppearance(),
    mountLinks({
      internal(url) {
        const browserHere = popout === "browser" || (popout === undefined && !popped.get().has("browser"));
        if (browserHere) go("browser", { url });
        else {
          void rpc<RouteShape>("browser.tabs.open", { url })
            .catch(() => {})
            .then(() => popOutView("browser"));
        }
      },
    }),
  );

  registerCommands();
  renderRail();
  sync();
  const nativeControls = nativeWindow();
  if (nativeControls) offs.push(mountWindowDrag(shell, nativeControls, popout !== undefined));

  return () => {
    for (const off of offs) off();
    for (const off of unregister) off();
    toolObserver.disconnect();
    topResize.disconnect();
    unmountView?.();
    unmountView = undefined;
    shownId = undefined;
    viewTitle.set(undefined);
    shell.remove();
  };
}
