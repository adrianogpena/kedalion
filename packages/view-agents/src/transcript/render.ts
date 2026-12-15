import type { TraceStep } from "@kedalion/contract/agents";
import { renderMarkdown } from "../../../editor/src/markdown";
import { agentsTranscriptStrings as S } from "@kedalion/strings";
import { countsText, fmtDur, fmtN, metaText, toolView, turnMeta, type Mode, type ToolView, type Turn } from "./model";

type Attrs = Record<string, string>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, attrs?: Attrs): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

const badge = (text: string, title: string, variant = "quiet"): HTMLElement => h("span", "nc-badge", text, { "data-variant": variant, title });

const str = (s: TraceStep, k: keyof TraceStep): string => (typeof s[k] === "string" ? (s[k] as string) : "");

export interface Built {
  el: HTMLElement;
  destroy(): void;
}

class Ctx {
  readonly cleanups: (() => void)[] = [];

  md(into: HTMLElement, text: string): void {
    into.classList.add("ag-md");
    const view = renderMarkdown(into, { text, rawUrl: (p) => p, onLink: () => {}, mermaid: false });
    this.cleanups.push(() => view.destroy());
  }
}

function row(c: Ctx, who: "user" | "assistant", label: string, text: string, markdown: boolean): HTMLElement {
  const r = h("div", "nc-turn-row", undefined, { "data-who": who });
  r.append(h("span", "nc-turn-who", label));
  if (markdown) c.md(r.appendChild(h("div")), text);
  else r.append(h("p", undefined, text));
  return r;
}

function promptRow(step: TraceStep): HTMLElement {
  const r = h("div", "nc-turn-row ag-tr-prompt", undefined, { "data-who": "user" });
  r.append(h("span", "nc-turn-who", S.you));
  const p = h("p");
  const source = str(step, "source");
  if (source) p.append(badge(source, source), " ");
  if (step.marker === "continued") p.append(h("em", undefined, S.continued), " ");
  p.append(str(step, "detail") || step.label);
  r.append(p);
  return r;
}

function diffBlock(edits: { old: string; new: string }[]): HTMLElement {
  const pre = h("pre", "ag-diff");
  const line = (op: string, text: string) => pre.append(h("span", undefined, text, { "data-op": op }), "\n");
  for (const e of edits) {
    if (e.old) for (const l of e.old.split("\n")) line("del", `-${l}`);
    for (const l of e.new.split("\n")) line("add", `+${l}`);
  }
  return pre;
}

const OUT_CAP = 4000;
const VALUE_CAP = 600;

const cut = (text: string, cap: number): string => (text.length > cap ? `${text.slice(0, cap)}\n… ${text.length - cap} more characters` : text);

/** A tool input as `key: value` lines instead of a JSON dump; text that is not a JSON object is kept. */
function inputLines(raw: string): string {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return cut(raw, OUT_CAP);
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return cut(raw, OUT_CAP);
  const lines = Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${cut(typeof x === "string" ? x : JSON.stringify(x), VALUE_CAP)}`);
  return cut(lines.join("\n"), OUT_CAP);
}

function outBlock(text: string, error: boolean): HTMLElement {
  return h("pre", "ag-out", cut(text, OUT_CAP), error ? { "data-err": "" } : undefined);
}

function toolEl(t: ToolView, open: boolean): HTMLElement {
  const d = h("details", "ag-tool", undefined, { "data-st": t.status });
  if (t.step.toolUseId) d.dataset.toolUseId = String(t.step.toolUseId);
  if (typeof t.step.ts === "number") d.dataset.ts = String(t.step.ts);
  if (open) d.open = true;
  const sum = h("summary");
  sum.append(h("span", "ag-dot", undefined, { "aria-hidden": "true" }), h("b", undefined, t.name));
  sum.append(h("span", "ag-res", `→ ${t.result}`, { title: S.result }));
  if (t.label) sum.append(h("code", undefined, t.label));
  if (t.server) sum.append(badge(t.server, S.mcpServer));
  if (t.shotKb !== undefined) sum.append(badge(`img ${t.shotKb} KB`, S.screenshot));
  if (t.denied) sum.append(badge(S.denied, S.denied));
  else if (t.exit !== undefined) sum.append(badge(S.exit(t.exit), S.exit(t.exit), "crit"));
  if (t.durationMs !== undefined) sum.append(h("small", undefined, fmtDur(t.durationMs)));
  d.append(sum);
  const fill = (): void => {
    const body = h("div", "ag-tool-body");
    if (t.edits) body.append(diffBlock(t.edits));
    else if (t.input) body.append(h("pre", "ag-out", inputLines(t.input)));
    if (t.output && !t.edits) body.append(outBlock(t.output, t.status === "error"));
    if (t.readRange) body.append(h("small", "ag-st-sub", S.lines(t.readRange)));
    d.append(body);
  };
  if (open) fill();
  else d.addEventListener("toggle", () => d.querySelector(".ag-tool-body") || fill(), { once: false });
  return d;
}

function subagentEl(c: Ctx, t: ToolView): HTMLElement {
  const sub = t.subagent!;
  const st = h("div", "ag-st", undefined, { "data-k": "sub" });
  st.append(h("span", "ag-st-k", S.agentKey));
  const b = h("div", "ag-st-b");
  const head = h("div", "ag-st-h");
  head.append(h("b", undefined, sub.type ?? S.agent), h("code", undefined, sub.description ?? t.label));
  if (sub.model) head.append(badge(sub.model, sub.model));
  head.append(badge(t.status === "running" ? S.running : t.status, t.status));
  const ms = sub.durationMs ?? t.durationMs;
  if (ms !== undefined) head.append(h("small", undefined, fmtDur(ms)));
  b.append(head);
  const result = sub.result ?? t.output;
  if (result) {
    const s = h("div", "ag-st-sum");
    c.md(s, result);
    b.append(s);
  }
  if (sub.tokens !== undefined || sub.toolUses !== undefined) b.append(h("small", "ag-st-sub", S.agentTokens(fmtN(sub.tokens ?? 0), sub.toolUses ?? 0)));
  st.append(b);
  return st;
}

function stepEl(c: Ctx, turn: Turn, i: number): HTMLElement | null {
  const s = turn.steps[i]!;
  if (s === turn.final) return null;
  if (s.kind === "thinking") {
    const st = h("div", "ag-st", undefined, { "data-k": "think" });
    const tk = s.tokens as { output?: number } | undefined;
    st.append(h("span", "ag-st-k", S.thinkingKey), h("span", undefined, S.thinking(tk?.output ?? null)));
    return st;
  }
  if (s.kind === "assistant") {
    if (s.error === true) return null;
    const st = h("div", "ag-st", undefined, { "data-k": "say" });
    st.append(h("span", "ag-st-k", S.claude));
    c.md(st.appendChild(h("div")), str(s, "detail") || s.label);
    return st;
  }
  if (s.kind === "tool") {
    const v = toolView(s, turn.steps[i + 1]);
    return v.subagent ? subagentEl(c, v) : toolEl(v, true);
  }
  const st = h("div", "ag-st", undefined, { "data-k": "user" });
  const marker = str(s, "marker");
  if (marker) st.dataset.marker = marker;
  st.append(h("span", "ag-st-k", S.you));
  const source = str(s, "source");
  const span = h("span");
  if (source) span.append(badge(source, source), " ");
  span.append(str(s, "detail") || s.label);
  st.append(span);
  return st;
}

function foldedEl(c: Ctx, turn: Turn): HTMLElement | null {
  if (turn.calls.length === 0 && turn.inter.length === 0) return null;
  const d = h("details", "nc-turn-tools");
  const sum = h("summary");
  if (turn.calls.length) sum.append(S.foldTools(turn.calls.length), " ", h("span", "nc-turn-n", countsText(turn.calls)));
  else sum.append(S.foldText);
  d.append(sum);
  const ul = h("ul");
  turn.steps.forEach((s, i) => {
    if (s.kind === "tool") {
      const v = toolView(s, turn.steps[i + 1]);
      const li = h("li");
      if (v.subagent) {
        li.append(h("b", undefined, S.agent), " ", h("small", undefined, `${v.subagent.type ?? ""}: ${v.subagent.description ?? v.label} ⎿ ${v.status}`));
      } else li.append(toolEl(v, false));
      ul.append(li);
    } else if (s.kind === "assistant" && turn.inter.includes(s)) {
      const li = h("li");
      c.md(li.appendChild(h("div")), str(s, "detail") || s.label);
      ul.append(li);
    }
  });
  d.append(ul);
  return d;
}

function errorBanner(text: string): HTMLElement {
  const b = h("div", "nc-banner nc-tone-crit ag-bn", undefined, { role: "alert" });
  b.append(h("div", "nc-banner-text", text));
  return b;
}

/** One turn as an `article.nc-turn`: Full shows every step, Compact the prompt, one folded line and the final reply. */
export function buildTurn(turn: Turn, mode: Mode): Built {
  const c = new Ctx();
  const art = h("article", "nc-turn ag-turn", undefined, { "data-key": turn.key, "data-mode": mode });
  if (turn.error !== undefined) art.dataset.err = "";
  if (turn.prompt) art.append(promptRow(turn.prompt));
  if (mode === "full") {
    turn.steps.forEach((_, i) => {
      const e = stepEl(c, turn, i);
      if (e) art.append(e);
    });
  } else {
    const f = foldedEl(c, turn);
    if (f) art.append(f);
  }
  if (turn.final) art.append(row(c, "assistant", S.claude, str(turn.final, "detail") || turn.final.label, true));
  if (mode === "full") {
    const meta = turnMeta(turn);
    if (meta) art.append(h("div", "ag-note", metaText(meta)));
  }
  if (turn.error !== undefined) art.append(errorBanner(turn.error));
  return {
    el: art,
    destroy() {
      for (const f of c.cleanups) f();
      c.cleanups.length = 0;
    },
  };
}
