/**
 * A terminal tab: the xterm view on a session of a shell in the tab's folder. The session id is kept in the
 * route; unmounting only drops the socket (`watch.ts` closes the sessions of closed tabs).
 */
import { RpcError } from "../../../ui/src/core/rpc";
import { effect } from "../../../ui/src/core/signal";
import { type ConnectionStatus, createTerminal, type TerminalHandle, type TerminalSettings } from "../../../xterm/src";
import { xtermTerminalStrings as terminalStrings, explorerTerminalTabStrings as S } from "@kedalion/strings";
import { fill } from "../../../xterm/src/fill";
import type { HostTabView, TabContext } from "../host/kinds";
import { findTab, navigate } from "../model/layout";
import type { FileRef, Route, Workspace } from "../types";
import { type Opened, type TerminalApi, terminalApi } from "./api";
import { createFindBar } from "./find-bar";
import { APP_COMMANDS, createAppKeys, keyOverrides } from "./keys";
import { locatePath } from "./links";
import "./terminal.css";

export interface TerminalTabOptions {
  /** A folder link: show it in the tree. */
  reveal(ref: FileRef): void;
  /** Tests pass fakes. */
  api?: TerminalApi;
  create?: typeof createTerminal;
}

const SETTINGS = ["fontSize", "cursorStyle", "cursorBlink", "copyOnSelect", "rightClickPaste", "ligatures", "scrollbar", "scrollback"] as const;

/** One session, one tab: a second interactive attach would take the session away from the first. */
const claims = new WeakMap<Workspace, Map<string, string>>();
/** The hint shows above the first new terminal of an app run. */
let hinted = false;

export function resetTerminalHint(): void {
  hinted = false;
}

export function mountTerminalTab({ state, tab, host }: TabContext, options: TerminalTabOptions): HostTabView {
  const { workspace, deps, projects } = state;
  const api = options.api ?? terminalApi;
  const create = options.create ?? createTerminal;
  const doc = host.ownerDocument;
  const claimed = claims.get(workspace) ?? new Map<string, string>();
  claims.set(workspace, claimed);

  const root = doc.createElement("div");
  root.className = "nc-term ex-term";
  root.setAttribute("aria-label", S.label);
  root.dataset.focusScope = "terminal";
  root.innerHTML = `<div class="ex-term-hint" hidden><span></span><button class="nc-btn" data-size="sm" data-variant="quiet" type="button"></button></div><div class="ex-term-find" role="search" hidden></div><div class="nc-term-screen"></div><p class="nc-term-status" role="status"></p><div class="nc-term-exit" hidden><span></span><button class="nc-btn" data-size="sm" type="button"></button></div>`;
  host.append(root);
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const screen = $(".nc-term-screen");
  const statusLine = $(".nc-term-status");
  const bar = $(".nc-term-exit");
  const barText = $(".nc-term-exit > span");
  const action = $<HTMLButtonElement>(".nc-term-exit > button");

  const hint = $(".ex-term-hint");
  hint.querySelector("span")!.textContent = S.hint;
  const dismiss = hint.querySelector("button")!;
  dismiss.textContent = S.dismiss;
  dismiss.addEventListener("click", () => {
    hint.remove();
    handle.focus();
  });

  const routeNow = (): Extract<Route, { kind: "terminal" }> | undefined => {
    const route = findTab(workspace.layout.get(), tab.id)?.route;
    return route?.kind === "terminal" ? route : undefined;
  };
  let session = tab.route.kind === "terminal" ? tab.route.session : undefined;
  if (!session && !hinted) {
    hinted = true;
    hint.hidden = false;
  }

  let shell: string | undefined;
  let handle: TerminalHandle;
  let visible = true;
  let gone = false;

  const settings = (): TerminalSettings => Object.fromEntries(SETTINGS.map((key) => [key, deps.setting(`terminal.${key}`)]));

  function showBar(text: string, label: string, run: () => void, failed = false): void {
    barText.textContent = text;
    bar.classList.toggle("nc-tone-crit", failed);
    action.textContent = label;
    action.onclick = run;
    bar.hidden = false;
  }

  /** An answer of the server that another try would repeat. */
  function failed(error: RpcError): void {
    if (error.code !== "terminalLimit") return showBar(error.message, S.retry, restart, true);
    screen.innerHTML = `<div class="ex-center"><h3></h3><p></p></div>`;
    screen.querySelector("h3")!.textContent = S.limitTitle;
    screen.querySelector("p")!.textContent = S.limitText;
    showBar(S.limitTitle, S.retry, restart, true);
  }

  function claim(id: string): void {
    session = id;
    claimed.set(id, tab.id);
  }

  function release(): void {
    if (session && claimed.get(session) === tab.id) claimed.delete(session);
  }

  async function connect(current: () => boolean): Promise<Opened> {
    const id = session;
    if (id && (claimed.get(id) ?? tab.id) === tab.id) {
      claim(id);
      try {
        const opened = await api.attach(id);
        // Never settles for a dead view: the connection would close the session as an orphan.
        return current() ? opened : new Promise<Opened>(() => {});
      } catch (error) {
        if (!(error instanceof RpcError && error.code === "terminalSession")) throw error;
        release();
      }
    }
    const route = routeNow();
    if (!route) return new Promise<Opened>(() => {});
    const opened = await api.open({ cols: 80, rows: 24, root: route.project, path: route.path });
    // A dead view gets the reply all the same, so the connection closes what nothing will show.
    if (!current()) return opened;
    claim(opened.session);
    const now = routeNow();
    if (now) workspace.update((l) => navigate<Route>(l, tab.id, { ...now, session: opened.session }, { replace: true }));
    return opened;
  }

  async function readShell(id: string): Promise<void> {
    const list = await api.sessions().catch(() => []);
    shell = list.find((s) => s.id === id)?.shell;
  }

  const appKey = createAppKeys();
  const findBar = createFindBar($(".ex-term-find"), () => handle);

  function onStatus(status: ConnectionStatus): void {
    statusLine.textContent = status === "connecting" || status === "reconnecting" ? terminalStrings.status[status] : "";
    if (status === "open") bar.hidden = true;
    else if (status === "ended") showBar(terminalStrings.status.ended, S.restart, restart);
    else if (status === "detached") showBar(terminalStrings.status.detached, S.retry, () => handle.retry());
  }

  function start(): void {
    let alive = true;
    const current = () => alive && !gone;
    const box = doc.createElement("div");
    box.className = "ex-term-box";
    screen.replaceChildren(box);
    bar.hidden = true;
    const made = create(box, {
      view: "interactive",
      settings: settings(),
      async open() {
        try {
          const opened = await connect(current);
          if (current()) void readShell(opened.session);
          return opened;
        } catch (error) {
          // The connection retries a lost network or a server error; anything else would fail again.
          if (!(error instanceof RpcError) || error.status === 0 || error.status >= 500 || !current()) throw error;
          failed(error);
          return new Promise<Opened>(() => {});
        }
      },
      get shell() {
        return shell;
      },
      keys: keyOverrides(),
      appKey,
      confirm: (opts) => deps.ask.confirm(opts),
      onStatus,
      onExit: (code) =>
        showBar(code === null ? terminalStrings.status.exitedNoCode : fill(terminalStrings.status.exited, { code }), S.restart, restart, code !== 0),
      onFind: () => findBar.open(),
      links: {
        resolve: (paths) => (session ? api.resolvePaths(session, paths) : Promise.resolve(paths.map(() => null))),
        open(path, line) {
          const at = locatePath(path, projects.list.get());
          if (!at) deps.notify.notice(S.outside(path));
          else if (at.folder) options.reveal(at.ref);
          else workspace.openFile(at.ref, line === undefined ? {} : { line });
        },
      },
    });
    box.querySelector(".xterm")?.setAttribute("data-keys-allow", APP_COMMANDS.join(" "));
    made.setVisible(visible);
    handle = {
      ...made,
      destroy() {
        alive = false;
        made.destroy();
      },
    };
  }

  /** A new shell in the tab's folder, in place of the one that ended. */
  function restart(): void {
    handle.destroy();
    release();
    const ended = session;
    session = undefined;
    shell = undefined;
    const now = routeNow();
    if (ended && now) {
      const { session: _ended, ...rest } = now;
      workspace.update((l) => navigate<Route>(l, tab.id, rest, { replace: true }));
    }
    start();
    handle.focus();
  }

  start();
  const stopSettings = effect(() => handle.setSettings(settings()));

  return {
    shown(on) {
      visible = on;
      handle.setVisible(on);
    },
    focus: () => handle.focus(),
    update: (next) => next.route.kind === "terminal",
    command(name) {
      if (name === "terminal.find") findBar.open();
      else if (name === "terminal.prevCommand") handle.scrollToPrompt(-1);
      else if (name === "terminal.nextCommand") handle.scrollToPrompt(1);
      else handle.runCommand(name as Parameters<TerminalHandle["runCommand"]>[0]);
    },
    destroy() {
      gone = true;
      stopSettings();
      release();
      handle.destroy();
      root.remove();
    },
  };
}
