import type { SubagentInfo } from "@kedalion/contract/agents";
import { agentsTrajectoryStrings as S } from "@kedalion/strings";
import { box, button, h, icon, table } from "./dom";
import { fmtDuration, fmtMoney, fmtTokens, promptsOf, statsOf, type Step } from "./model";

export function promptsView(steps: Step[], onOpen: (i: number) => void): HTMLElement {
  const rows = promptsOf(steps);
  if (!rows.length) return h("p", { class: "tj-none" }, S.noPrompts);
  const wrap = table(
    [...S.prompts.columns],
    [...rows].reverse().map((p) => [p.n, p.head, S.prompts.chars(fmtTokens(p.length)), p.steps, p.tools, p.errors, fmtDuration(p.toolMs) || "–", fmtTokens(p.outputTokens), fmtMoney(p.cost)]),
    2,
  );
  wrap.querySelectorAll("tbody tr").forEach((tr, k) => {
    const p = [...rows].reverse()[k]!;
    tr.setAttribute("data-i", String(p.i));
    if (p.errors > 0) tr.children[5]?.classList.add("tj-bad");
    tr.addEventListener("click", () => onOpen(p.i));
  });
  return wrap;
}

interface AgentExtras {
  type?: string;
  description?: string;
  model?: string;
  background?: boolean;
  phase?: string;
  summary?: string;
  tokens?: number;
  toolUses?: number;
  durationMs?: number;
  cost?: number;
  current?: string;
}

const TONE: Record<string, string> = { running: "nc-tone-info", done: "nc-tone-ok", failed: "nc-tone-crit", stopped: "" };

export function agentsView(agents: readonly SubagentInfo[], onOpen: (a: SubagentInfo) => void): HTMLElement {
  if (!agents.length) return h("p", { class: "tj-none" }, S.noAgents);
  const wrap = h("div", { class: "tj-agents" });
  for (const a of agents) {
    const x = a as SubagentInfo & AgentExtras;
    const meta = [x.type, x.model, x.background ? S.agents.background : S.agents.foreground, x.phase && S.agents.phase(x.phase)].filter(Boolean) as string[];
    const open = button(S.agents.open, { "data-agent": a.agentId }, () => onOpen(a));
    open.append(icon("chevron-right"));
    wrap.append(
      h(
        "article",
        { class: "tj-agent", "data-area": "agents" },
        h("header", {}, h("b", {}, x.description ?? a.label), h("span", { class: `nc-badge ${TONE[a.status] ?? ""}` }, S.agents.status[a.status] ?? a.status), open),
        h("p", { class: "tj-meta" }, ...meta.map((m) => h("span", {}, m))),
        x.current ? h("p", { class: "tj-now" }, h("span", { class: "nc-dot nc-tone-info nc-breathe" }), x.current) : null,
        x.summary || a.result ? h("p", {}, x.summary || a.result || "") : null,
        h(
          "p",
          { class: "tj-meta" },
          h("span", {}, S.agents.tokens(fmtTokens(x.tokens) || "0")),
          h("span", {}, S.agents.toolUses(x.toolUses ?? 0)),
          h("span", {}, fmtDuration(x.durationMs) || "–"),
          h("span", {}, fmtMoney(x.cost ?? 0)),
        ),
      ),
    );
  }
  return wrap;
}

export function statsView(steps: Step[], agentCount: number): HTMLElement {
  const st = statsOf(steps);
  const T = S.stats;
  const tokens = st.totals.input + st.totals.output + st.totals.cacheRead + st.totals.cacheWrite;
  const tiles: [string, string | number][] = [
    [T.steps, st.steps],
    [T.toolCalls, st.toolCalls],
    [T.errors, st.errors],
    [T.tokens, fmtTokens(tokens) || "0"],
    [T.cost, fmtMoney(st.totals.cost)],
    [T.subagents, agentCount],
  ];
  const root = h("div", { class: "tj-stats" });
  root.append(h("dl", { class: "nc-stats" }, ...tiles.map(([a, b]) => h("div", { class: "nc-stat" }, h("dt", { class: "nc-label" }, a), h("dd", { class: "nc-stat-value" }, String(b))))));

  const areaBar = h("div", { class: "tj-stack", role: "img", "aria-label": T.byArea });
  for (const a of st.byArea) areaBar.append(h("span", { "data-area": a.area, style: `flex:${a.n}`, title: `${S.areas[a.area] ?? a.area} ${a.n}` }));
  root.append(
    box(
      T.byArea,
      areaBar,
      h("p", { class: "tj-meta" }, ...st.byArea.map((a) => h("span", { class: "tj-chip", "data-area": a.area }, h("i"), `${S.areas[a.area] ?? a.area} `, h("b", {}, String(a.n)), ` · ${Math.round((a.n / Math.max(1, st.steps)) * 100)}%`))),
    ),
  );

  const grid = h("div", { class: "tj-grid" });
  grid.append(box(T.perTool, table([...T.toolCols], st.tools.map((t) => [t.tool, t.calls, t.errors, fmtDuration(t.totalMs) || "–", fmtTokens(t.resultTokens) || "0"]))));
  grid.append(box(T.models, table([...T.modelCols], st.models.map((m) => [m.model, m.steps, fmtTokens(m.tokens) || "0", m.cost ? fmtMoney(m.cost) : "–"]))));
  const kindRows: (string | number)[][] = st.kindCost.map((k) => [T.kinds[k.kind] ?? k.kind, fmtTokens(k.tokens) || "0", fmtMoney(k.cost)]);
  if (st.totals.unpricedTokens) kindRows.push([T.unpriced, fmtTokens(st.totals.unpricedTokens), T.notInCost]);
  grid.append(box(T.kindCost, table([...T.kindCols], kindRows)));
  grid.append(
    box(
      T.sides,
      table([...T.sideCols], [
        [T.main, st.main.steps, st.main.tools, fmtTokens(st.main.tokens) || "0", fmtMoney(st.main.cost)],
        [T.sub, st.sub.steps, st.sub.tools, fmtTokens(st.sub.tokens) || "0", fmtMoney(st.sub.cost)],
      ]),
    ),
  );
  const timeTotal = st.toolMs + st.waitMs;
  grid.append(
    box(
      T.time,
      h("div", { class: "nc-meter" }, h("span", { class: "nc-meter-head" }, h("span", {}, T.timeRead(fmtDuration(st.toolMs) || "0s", fmtDuration(st.waitMs) || "0s")), h("span", { class: "nc-num" }, `${timeTotal ? Math.round((st.toolMs / timeTotal) * 100) : 0}`, h("small", {}, T.toolsPct))), h("meter", { class: "nc-meter-bar", min: 0, max: Math.max(1, timeTotal), value: st.toolMs })),
    ),
  );
  if (st.context.length) {
    const max = Math.max(...st.context);
    const pts = st.context.map((v, i) => `${((i / Math.max(1, st.context.length - 1)) * 100).toFixed(1)},${(40 - (v / max) * 38).toFixed(1)}`).join(" ");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "nc-spark");
    svg.setAttribute("viewBox", "0 0 100 40");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", T.contextAria);
    const poly = (cls: string, tag: string, points: string) => {
      const p = document.createElementNS("http://www.w3.org/2000/svg", tag);
      p.setAttribute("class", cls);
      p.setAttribute("points", points);
      return p;
    };
    svg.append(poly("nc-spark-area", "polygon", `0,40 ${pts} 100,40`), poly("nc-spark-line", "polyline", pts));
    grid.append(box(T.context(fmtTokens(max)), h("span", { class: "nc-spark-box tj-spark" }, svg)));
  }
  grid.append(box(T.heaviest, table([...T.heaviestCols], st.heaviest.map((x) => [x.label.slice(0, 48), x.tool, fmtTokens(x.tokens)]))));
  grid.append(
    box(T.promptStats, table([...T.promptCols], [[T.count, st.prompts.count], [T.average, `${fmtTokens(st.prompts.avg) || "0"} chars`], [T.longest, `${fmtTokens(st.prompts.longest) || "0"} chars`]])),
  );
  grid.append(box(T.errorGroups, table([...T.errorCols], st.errorGroups.map((e) => [e.text, e.n]))));
  grid.append(box(T.files, table([...T.fileCols], st.files.map((f) => [S.files.state[f.kind] ?? f.kind, f.n]))));
  root.append(grid);
  return root;
}
