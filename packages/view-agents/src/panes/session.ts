import { rpc } from "../../../ui/src/core/rpc";
import { notify } from "../../../ui/src/core/services";
import { openTerminal } from "../api";
import { agentsPanesStrings as S } from "@kedalion/strings";

import { takeReveal } from "../trajectory";
import { mountTranscript, sessionMode, setSessionMode, type Mode, type TranscriptHandle } from "../transcript";
import { setting } from "../../../ui/src/core/config";
import { button, h, icon } from "./dom";
import { APP_COMMANDS, createAppKeys } from "./app-keys";
import { createHead } from "./head";
import { gitText, relTime, shortCwd } from "./model";
import { liveTerminals } from "./terminals";
import type { Pane, PaneParts, SessionPaneEnv, TerminalLike, TerminalOptionsLike } from "./types";

const ERROR_KEY = "agents.pane";

/** Applies a pending Trajectory "Show in transcript" request once the transcript has loaded; the returned function retries it (a pane that stays mounted gets the request after `ctx.open`). */
function revealWhenReady(transcript: TranscriptHandle, id: string): () => void {
  let ready = false;
  const attempt = (): void => {
    if (!ready) return;
    const r = takeReveal(id);
    if (r) transcript.reveal({ ...(r.toolUseId ? { toolUseId: r.toolUseId } : {}), ...(r.ts !== undefined ? { ts: r.ts } : {}) });
  };
  void transcript.ready.then(() => {
    ready = true;
    attempt();
  });
  return attempt;
}

const run = (parts: PaneParts, id: string, action: string): void => {
  parts
    .headActions([id])
    .find((i) => i.id === action)
    ?.run();
};

async function loadXterm(): Promise<(el: HTMLElement, o: TerminalOptionsLike) => TerminalLike> {
  const m = await import("../../../xterm/src/index");
  return m.createTerminal as unknown as (el: HTMLElement, o: TerminalOptionsLike) => TerminalLike;
}

async function attachByAgentSession(id: string, launchId?: string | null): Promise<{ session: string; ticket: string }> {
  const list = (await rpc("terminal.sessions", {} as never)) as { id: string; meta?: { agentSession?: string; launchId?: string } }[];
  const found = list.find((s) => s.meta?.agentSession === id) ?? (launchId ? list.find((s) => s.meta?.launchId === launchId) : undefined);
  if (!found) throw new Error(S.openFailed);
  return (await rpc("terminal.attach", { session: found.id } as never)) as { session: string; ticket: string };
}

const closeSession = async (session: string): Promise<void> => {
  await rpc("terminal.close", { session } as never);
};

/** Live (ours): head, xterm terminal, exit bar once the process ended. */
export function mountLive(el: HTMLElement, env: SessionPaneEnv): Pane & { ended(): boolean } {
  const { ctx, parts, id, prepared } = env;
  const head = createHead(ctx, parts, id);
  const host = h("div", "ag-termhost", { "aria-label": S.terminalLabel });
  const exit = h("div", "nc-term-exit ag-term-exit", { role: "status" });
  exit.hidden = true;
  el.append(head.el, host, exit);

  const appKey = createAppKeys();
  let term: TerminalLike | undefined;
  let ptySession: string | undefined;
  let ended = false;
  let exitCode: number | null = null;
  let destroyed = false;

  const paintHead = (): void => head.update(env.session(), [ended ? "restart" : "stop", "copyResponse", "trajectory"]);

  let elsewhere = false;
  let tookOver = false;
  const paintElsewhere = (): void => {
    elsewhere = true;
    exit.hidden = false;
    exit.classList.remove("nc-tone-crit");
    exit.replaceChildren(h("span", undefined, undefined, S.openedElsewhere), button({ label: S.useHere, act: "useHere", onClick: () => { tookOver = true; term?.retry?.(); } }));
  };

  const paintExit = (): void => {
    exit.hidden = !ended && !elsewhere;
    exit.replaceChildren();
    if (!ended) return;
    const failed = exitCode !== null && exitCode !== 0;
    exit.classList.toggle("nc-tone-crit", failed);
    exit.append(h("span", undefined, undefined, failed ? S.exitCode(exitCode as number) : S.sessionStopped));
    exit.append(button({ label: S.restart, act: "restart", onClick: () => run(parts, id, "restart") }));
    exit.append(
      button({
        label: S.closeEnded,
        act: "closeEnded",
        onClick: () => {
          const s = ptySession;
          term?.destroy();
          term = undefined;
          void (s ? (parts.closeTerminal ?? closeSession)(s) : Promise.resolve()).catch(() => {}).finally(() => env.onClosed());
        },
      }),
    );
  };

  let fresh = prepared;
  async function open(): Promise<{ session: string; ticket: string }> {
    try {
      const launch = fresh;
      fresh = undefined;
      const r = launch
        ? await (parts.openTerminal ?? openTerminal)({ cols: 120, rows: 30, launcher: launch.launcher, dir: launch.cwd })
        : await (parts.attachTerminal ?? attachByAgentSession)(id, env.session()?.launchId ?? null);
      ptySession = r.session;
      notify.errorBar(ERROR_KEY, undefined);
      return r;
    } catch (e) {
      notify.errorBar(ERROR_KEY, e instanceof Error && e.message ? e.message : S.openFailed);
      throw e;
    }
  }

  paintHead();
  void (parts.loadTerminal ?? loadXterm)().then((create) => {
    if (destroyed) return;
    term = create(host, {
      open,
      view: "interactive",
      settings: {},
      autoFocus: false,
      appKey,
      onStatus: (st) => {
        if (ended) return;
        if (st === "detached") paintElsewhere();
        else if (st === "open" && elsewhere) {
          elsewhere = false;
          paintExit();
          if (tookOver) term?.focus();
        }
      },
      onExit: (code) => {
        if (term && liveTerminals(ctx).get(id) === term) liveTerminals(ctx).delete(id);
        ended = true;
        exitCode = code;
        paintExit();
        paintHead();
        setTimeout(() => { if (!destroyed) env.onEnded(); }, 0);
      },
    });
    host.querySelector(".xterm")?.setAttribute("data-keys-allow", APP_COMMANDS.join(" "));
    liveTerminals(ctx).set(id, term);
  });

  let seenLive = env.session()?.live === true;
  // The terminal does not always report an exit (stopped from Kedalion, /exit): the session list is the second source.
  const update = (): void => {
    const s = env.session();
    if (s?.live) seenLive = true;
    else if (seenLive && s && !s.external && !ended) {
      ended = true;
      setTimeout(() => { if (!destroyed) env.onEnded(); }, 0);
    }
    paintHead();
  };

  return {
    ended: () => ended,
    update,
    destroy() {
      destroyed = true;
      if (term && liveTerminals(ctx).get(id) === term) liveTerminals(ctx).delete(id);
      term?.destroy();
      term = undefined;
      el.replaceChildren();
    },
  };
}

/** Outside session (external or hanging): head, bar, compact transcript fed by `agents.tail`. */
export function mountFollow(el: HTMLElement, env: SessionPaneEnv): Pane {
  const { ctx, parts, id } = env;
  const head = createHead(ctx, parts, id);
  const bar = h("div", "nc-banner ag-bar");
  el.append(head.el, bar);
  const body = h("div", "ag-pane-body");
  el.append(body);
  const transcript: TranscriptHandle = mountTranscript(body, { ctx, sessionId: id, mode: "compact", follow: true });
  const reveal = revealWhenReady(transcript, id);

  let lastHanging: boolean | undefined;
  const paint = (): void => {
    const s = env.session();
    const hanging = s?.hanging === true;
    head.update(s, hanging ? ["copyResponse", "trajectory"] : ["stop", "copyResponse", "trajectory"]);
    reveal();
    if (hanging === lastHanging) return;
    lastHanging = hanging;
    bar.replaceChildren();
    bar.classList.toggle("nc-tone-warn", hanging);
    bar.classList.toggle("nc-tone-info", !hanging);
    bar.append(h("div", "nc-banner-text", undefined, hanging ? S.hangingBar : S.externalBar));
    const act = hanging
      ? button({ label: S.closeHanging, variant: "danger", title: S.closeHangingTitle, act: "closeHanging", onClick: () => run(parts, id, "close") })
      : button({ label: S.takeOver, title: S.takeOverTitle, act: "takeOver", onClick: () => run(parts, id, "takeover") });
    act.classList.add("nc-banner-act");
    bar.append(act);
  };
  paint();

  return {
    update: paint,
    destroy() {
      transcript.destroy();
      el.replaceChildren();
    },
  };
}

/** Stopped: session card (title, status, meta, id, Start) above the transcript with its Compact/Full chips. */
export function mountStopped(el: HTMLElement, env: SessionPaneEnv): Pane {
  const { ctx, parts, id } = env;
  const info = h("section", "nc-sinfo ag-sinfo", { "aria-label": S.headLabel });
  const body = h("div", "ag-pane-body");
  el.append(info);

  let mode: Mode = sessionMode(id);
  const transcript: TranscriptHandle = mountTranscript(body, { ctx, sessionId: id, mode });
  const reveal = revealWhenReady(transcript, id);

  const toggle = h("div", "ag-trbar");
  const chips = h("div", "nc-chips", { role: "group", "aria-label": S.transcriptLabel });
  const chipOf = new Map<Mode, HTMLButtonElement>();
  const setPressed = (): void => {
    for (const [m, b] of chipOf) b.setAttribute("aria-pressed", String(m === mode));
  };
  for (const m of ["compact", "full"] as const) {
    const chip = h("button", "nc-chip", { type: "button", "data-tv": m }, m === "full" ? S.full : S.compact);
    chip.addEventListener("click", () => {
      mode = m;
      setSessionMode(id, m);
      transcript.setMode(m);
      setPressed();
    });
    chipOf.set(m, chip);
    chips.append(chip);
  }
  setPressed();
  toggle.append(h("span", "nc-label", undefined, S.transcriptLabel), chips);
  el.append(toggle, body);

  const paint = (): void => {
    const s = env.session();
    reveal();
    info.replaceChildren();
    if (!s) return;
    const headRow = h("div", "nc-shead");
    const title = h("h2", "nc-shead-title", { title: S.rename }, s.displayName);
    title.addEventListener("dblclick", () => run(parts, id, "rename"));
    headRow.append(title);
    const meta = h("p", "nc-sinfo-meta");
    const item = (name: string, text: string, title?: string): HTMLElement => {
      const span = h("span", undefined, { title });
      span.append(icon(name), document.createTextNode(text));
      return span;
    };
    meta.append(item("clock", S.ago(relTime(s.updatedAt))));
    if (s.cwd) meta.append(item("folder", shortCwd(s.cwd), s.cwd));
    const g = gitText(s.cwd ? ctx.store.git.get()[s.cwd] : null);
    if (g && setting<boolean | undefined>("agents.gitStatus") !== false) meta.append(item("branch", g, S.gitTitle));
    if (typeof s.exitCode === "number" && s.exitCode !== 0) meta.append(h("span", "nc-sinfo-fail", undefined, S.exitCodeShort(s.exitCode)));
    if (s.foreign === true) meta.append(h("span", undefined, undefined, S.account(s.account)));
    const row = h("div", "nc-sinfo-id");
    const copy = h("button", "nc-btn", { type: "button", "data-icon": true, "data-size": "sm", "data-variant": "quiet", "data-a": "copyId", title: S.copyId, "aria-label": S.copyId });
    copy.append(icon("copy"));
    copy.addEventListener("click", () => run(parts, id, "copyId"));
    row.append(h("span", undefined, undefined, S.sessionWord), h("code", undefined, undefined, s.id), copy);
    const start = h("div", "ag-sinfo-acts");
    start.append(
      button({ label: S.start, icon: "play", variant: "primary", title: S.startTitle, act: "start", onClick: () => run(parts, id, "start") }),
      button({ label: S.trajectory, title: S.trajectoryTitle, act: "trajectory", onClick: () => ctx.open({ kind: "insight", tab: "trajectory", sessionId: id }) }),
    );
    info.append(headRow, meta, row, start);
  };
  paint();

  return {
    update: paint,
    destroy() {
      transcript.destroy();
      el.replaceChildren();
    },
  };
}
