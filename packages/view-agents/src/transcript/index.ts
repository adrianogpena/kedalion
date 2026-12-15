import type { AgentsTail, TraceStep } from "@kedalion/contract/agents";
import { onTopic as socketOnTopic } from "../../../ui/src/core/socket";
import type { AgentsCtx } from "../ctx";
import { agentsTranscriptStrings as S } from "@kedalion/strings";
import "../css/transcript.css";
import { buildTurns, PAGE, setSessionMode, turnIndexOf, type Mode, type Turn } from "./model";
import { buildTurn, type Built } from "./render";

export { buildTurns, sessionMode, setSessionMode, toolView, turnMeta, type Mode, type Turn } from "./model";

export interface TranscriptOptions {
  ctx: AgentsCtx;
  sessionId: string;
  mode: Mode;
  /** Read-only follow pane: fed by `agents.tail` (the server starts the tail through `agents.preview`), no history call, no Load earlier. */
  follow?: boolean;
  /** Test seam; default is the socket `onTopic`. */
  onTopic?: (name: string, fn: (data: unknown) => void) => () => void;
}

export interface TranscriptHandle {
  destroy(): void;
  /** Shows 20 more turns above (history views only). */
  loadEarlier(): Promise<void>;
  /** Switches Full/Compact, keeping the turn at the top of the viewport; remembered per session in memory. */
  setMode(mode: Mode): void;
  /** Trajectory "Show in transcript": forces Full, loads back to the step's turn and scrolls to it; false when the step is not in the transcript. */
  reveal(at: { toolUseId?: string; ts?: number }): boolean;
  /** Resolves when the first load finished (or failed). */
  ready: Promise<void>;
}

const PINNED_PX = 40;

interface Slot {
  built: Built;
  sig: string;
  mode: Mode;
}

export function mountTranscript(el: HTMLElement, opts: TranscriptOptions): TranscriptHandle {
  const { ctx, sessionId, follow = false } = opts;
  const subscribe = opts.onTopic ?? socketOnTopic;
  let mode = opts.mode;
  let steps: TraceStep[] = [];
  let turns: Turn[] = [];
  let limit = PAGE;
  let pinned = true;
  let gone = false;
  let failed = false;
  const slots = new Map<string, Slot>();

  const root = document.createElement("div");
  root.className = "nc-transcript ag-transcript";
  root.setAttribute("role", "log");
  root.setAttribute("aria-live", "polite");
  root.setAttribute("aria-label", S.label);
  root.dataset.mode = mode;

  const bar = document.createElement("div");
  bar.className = "nc-transcript-bar";
  bar.hidden = true;
  const more = document.createElement("button");
  more.className = "nc-btn";
  more.type = "button";
  more.dataset.size = "sm";
  more.dataset.variant = "quiet";
  const up = document.createElement("span");
  up.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-arrow-up"/></svg>';
  const moreText = document.createElement("span");
  more.append(up.firstElementChild as Element, moreText);
  bar.append(more);

  const empty = document.createElement("p");
  empty.className = "ag-empty";
  empty.hidden = true;
  root.append(bar, empty);
  el.append(root);

  const start = () => Math.max(0, turns.length - limit);

  function reconcile(): void {
    const from = start();
    const wanted = turns.slice(from);
    const keep = new Set<string>();
    const order: HTMLElement[] = [];
    for (const t of wanted) {
      keep.add(t.key);
      let slot = slots.get(t.key);
      if (!slot || slot.sig !== t.sig || slot.mode !== mode) {
        slot?.built.destroy();
        const prev = slot?.built.el;
        slot = { built: buildTurn(t, mode), sig: t.sig, mode };
        if (prev?.parentNode) prev.replaceWith(slot.built.el);
        slots.set(t.key, slot);
      }
      order.push(slot.built.el);
    }
    for (const [key, slot] of slots) {
      if (keep.has(key)) continue;
      slot.built.destroy();
      slot.built.el.remove();
      slots.delete(key);
    }
    let ref: ChildNode | null = empty.nextSibling;
    for (const e of order) {
      if (e === ref) ref = ref.nextSibling;
      else root.insertBefore(e, ref);
    }
    const hidden = from;
    bar.hidden = follow || hidden === 0;
    moreText.textContent = S.loadEarlier(hidden);
    empty.hidden = turns.length > 0;
    empty.textContent = failed ? S.loadFailed : S.empty;
    root.dataset.mode = mode;
  }

  function stick(): void {
    if (pinned) root.scrollTop = root.scrollHeight;
  }

  function setSteps(next: TraceStep[]): void {
    steps = next;
    turns = buildTurns(steps);
    reconcile();
    stick();
  }

  const onScroll = () => {
    pinned = root.scrollHeight - root.scrollTop - root.clientHeight < PINNED_PX;
  };
  root.addEventListener("scroll", onScroll);

  async function loadEarlier(): Promise<void> {
    if (gone || follow || start() === 0) return;
    root.setAttribute("aria-busy", "true");
    const before = root.scrollHeight;
    limit += PAGE;
    pinned = false;
    reconcile();
    root.scrollTop += root.scrollHeight - before;
    await Promise.resolve();
    root.removeAttribute("aria-busy");
  }
  more.addEventListener("click", () => void loadEarlier());

  function topOfViewport(): { key: string; delta: number } | null {
    for (const [key, slot] of slots) {
      const e = slot.built.el;
      if (e.offsetTop + e.offsetHeight > root.scrollTop) return { key, delta: e.offsetTop - root.scrollTop };
    }
    return null;
  }

  function setMode(next: Mode): void {
    setSessionMode(sessionId, next);
    if (next === mode) return;
    const anchor = topOfViewport();
    mode = next;
    reconcile();
    const e = anchor ? slots.get(anchor.key)?.built.el : undefined;
    if (e && anchor) root.scrollTop = e.offsetTop - anchor.delta;
    else stick();
  }

  function reveal(at: { toolUseId?: string; ts?: number }): boolean {
    const idx = turnIndexOf(turns, at);
    if (idx < 0) return false;
    mode = "full";
    setSessionMode(sessionId, "full");
    if (idx < start()) limit = turns.length - idx;
    reconcile();
    pinned = false;
    const slot = slots.get(turns[idx]!.key);
    const tools = at.toolUseId !== undefined ? [...(slot?.built.el.querySelectorAll<HTMLElement>("[data-tool-use-id]") ?? [])] : [];
    const target = tools.find((t) => t.dataset.toolUseId === at.toolUseId) ?? slot?.built.el;
    target?.scrollIntoView?.({ block: "center" });
    return true;
  }

  const unsubs: (() => void)[] = [];
  let ready: Promise<void>;
  if (follow) {
    unsubs.push(
      subscribe("agents.tail", (data) => {
        const tail = data as AgentsTail;
        if (gone || tail?.sessionId !== sessionId || !Array.isArray(tail.events)) return;
        setSteps(tail.events);
      }),
    );
    ready = ctx.call("preview", { sessionId }).then(
      () => undefined,
      () => undefined,
    );
  } else {
    ready = ctx.call("trace", { sessionId }).then(
      (reply) => {
        if (gone) return;
        if ("steps" in reply && Array.isArray(reply.steps)) setSteps(reply.steps);
        else {
          failed = true;
          reconcile();
        }
      },
      () => {
        if (gone) return;
        failed = true;
        reconcile();
      },
    );
  }
  reconcile();

  return {
    ready,
    loadEarlier,
    setMode,
    reveal,
    destroy() {
      if (gone) return;
      gone = true;
      for (const u of unsubs) u();
      root.removeEventListener("scroll", onScroll);
      for (const slot of slots.values()) slot.built.destroy();
      slots.clear();
      root.remove();
    },
  };
}
