/** The lineage of one statement as a left-to-right graph: tables and CTEs feeding the main query. */
import { html } from "@kedalion/nocturne/escaping.js";
import { type LayoutPoint, type LineageEdge, type LineageNode, layoutGraph, lineageGraph, lineageOf, sqlNameKey } from "../../../lex/src/lineage";
import type { SqlProblem } from "../../../lex/src/lint";
import type { SqlOutline, SqlStatementOutline, SqlStep } from "../../../lex/src/outline";
import { explorerStepsStrings as S } from "@kedalion/strings";

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 3;
const PAD = 16;
const PAN_STEP = 40;
const CHAR_W = 7;
const TAG_CHAR_W = 6;
const OUTER = new Set(["left", "right", "full"]);

const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

export const statementTitle = (s: SqlStatementOutline): string => (s.target ? `${S.kind[s.kind]} ${s.target}` : S.kind[s.kind]);

const nodeLabel = (n: LineageNode) => (n.kind === "main" ? S.main : n.label);

function fitText(text: string, width: number, charW: number): string {
  const max = Math.max(1, Math.floor(width / charW));
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
}

/** A smooth path through the points, with horizontal tangents as the layout runs left to right. */
function edgePath(points: readonly LayoutPoint[]): string {
  if (!points.length) return "";
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const dx = (b.x - a.x) / 2;
    d += ` C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
  }
  return d;
}

function stepOf(statement: SqlStatementOutline, node: LineageNode): SqlStep | undefined {
  if (node.kind === "main") return statement.steps.find((s) => s.kind === "main");
  if (node.kind === "cte") return statement.steps.find((s) => s.kind === "cte" && `cte:${sqlNameKey(s.name)}` === node.id);
  return undefined;
}

export interface GraphView {
  update(outline: SqlOutline, problems: readonly SqlProblem[], cursor: number): void;
}

let markers = 0;

export function mountGraph(host: HTMLElement, onJump: (from: number) => void): GraphView {
  const doc = host.ownerDocument;
  const marker = `ex-graph-arrow-${++markers}`;
  host.innerHTML = String(
    html`<div class="ex-graph-bar"><select class="nc-input" aria-label="${S.statement}" title="${S.statement}"></select>
      <button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-graph="fit">${S.fit}</button>
      <button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-graph="in" aria-label="${S.zoomIn}" title="${S.zoomIn}">+</button>
      <button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-graph="out" aria-label="${S.zoomOut}" title="${S.zoomOut}">−</button></div>
    <div class="ex-graph-canvas nc-ring-inset" tabindex="0" role="img" aria-label="${S.graphLabel}"><svg class="ex-graph-svg"></svg><div class="ex-graph-tip" hidden></div></div>
    <p class="ex-graph-empty ex-dim" hidden>${S.graphEmpty}. ${S.graphEmptyHint}</p>`,
  );
  const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T & HTMLElement>(selector)!;
  const bar = $(".ex-graph-bar");
  const select = $<HTMLSelectElement>("select");
  const canvas = $(".ex-graph-canvas");
  const svg = $<SVGElement>("svg");
  const tip = $(".ex-graph-tip");

  let outline: SqlOutline = { statements: [], tables: [] };
  let problems: readonly SqlProblem[] = [];
  let cursor = 0;
  let picked: number | undefined;
  let statement: SqlStatementOutline | undefined;
  let graph: ReturnType<typeof lineageGraph> = { nodes: [], edges: [] };
  let size = { width: 0, height: 0 };
  let view = { x: 0, y: 0, k: 1 };
  let focus: Set<string> | undefined;
  let hover: LineageNode | undefined;
  /** Statement and node count of the fitted graph: an edit that keeps both keeps the view. */
  let fitted = "";

  const place = () => svg.querySelector("g[data-root]")?.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.k})`);

  function fit(): void {
    const { clientWidth: cw, clientHeight: ch } = canvas;
    if (!size.width || !cw || !ch) return;
    const k = clampZoom(Math.min((cw - PAD * 2) / size.width, (ch - PAD * 2) / size.height, 1.25));
    view = { x: (cw - size.width * k) / 2, y: (ch - size.height * k) / 2, k };
    place();
  }

  function zoomAt(factor: number, px = canvas.clientWidth / 2, py = canvas.clientHeight / 2): void {
    const k = clampZoom(view.k * factor);
    view = { x: px - ((px - view.x) * k) / view.k, y: py - ((py - view.y) * k) / view.k, k };
    place();
  }

  function light(): void {
    const lit = focus ?? (hover ? lineageOf(graph, hover.id) : undefined);
    for (const el of svg.querySelectorAll<SVGElement>("[data-node]")) el.classList.toggle("is-dim", !!lit && !lit.has(el.dataset.node!));
    for (const el of svg.querySelectorAll<SVGElement>("[data-from]")) {
      const hot = !!lit && lit.has(el.dataset.from!) && lit.has(el.dataset.to!);
      el.classList.toggle("is-hot", hot);
      el.classList.toggle("is-dim", !!lit && !hot);
    }
  }

  function draw(): void {
    const candidates = outline.statements.map((s, i) => ({ s, i })).filter((x) => x.s.steps.length);
    const atCursor = (candidates.find(({ s }) => cursor >= s.from && cursor <= s.to) ?? candidates[0])?.i;
    const current = picked !== undefined && candidates.some((c) => c.i === picked) ? picked : atCursor;
    statement = current === undefined ? undefined : outline.statements[current];
    bar.hidden = canvas.hidden = !statement;
    $(".ex-graph-empty").hidden = !!statement;
    hover = undefined;
    tip.hidden = true;
    if (!statement) return;
    select.innerHTML = String(html`${candidates.map(({ s, i }) => html`<option value="${i}">${S.option(i + 1, statementTitle(s))}</option>`)}`);
    select.value = String(current);

    graph = lineageGraph(statement);
    const layout = layoutGraph(graph, { heightOf: (n) => (n.tags.length ? 52 : 34), rankGap: 120, nodeGap: 26 });
    size = { width: layout.width, height: layout.height };
    const info = new Map<string, LineageEdge>();
    for (const e of graph.edges) if (!info.has(`${e.from}>${e.to}`)) info.set(`${e.from}>${e.to}`, e);
    const flagged = new Set(problems.filter((p) => p.statement === current && p.step !== undefined).map((p) => (p.step ? `cte:${sqlNameKey(p.step)}` : "main")));

    const edges = layout.edges.map((e) => {
      const edge = info.get(`${e.from}>${e.to}`);
      const end = e.points[e.points.length - 1];
      const join = edge?.join && edge.join !== "from" ? edge.join : undefined;
      return html`<g class="ex-graph-edge" data-from="${e.from}" data-to="${e.to}" data-outer="${String(!!join && OUTER.has(join))}">
        <path d="${edgePath(e.points)}" marker-end="url(#${marker})">${edge?.on ? html`<title>${edge.on}</title>` : ""}</path>
        ${join && end ? html`<text class="ex-graph-join" x="${end.x - 6}" y="${end.y - 5}" text-anchor="end">${join}</text>` : ""}</g>`;
    });
    const nodes = graph.nodes.map((n) => {
      const b = layout.nodes.get(n.id);
      if (!b) return "";
      let tagX = 10;
      const tags = n.tags.slice(0, 2).map((tag) => {
        const room = b.w - 8 - tagX;
        if (room < 24) return "";
        const text = fitText(tag, room - 12, TAG_CHAR_W);
        const w = Math.min(room, text.length * TAG_CHAR_W + 12);
        const x = tagX;
        tagX += w + 4;
        return html`<g transform="translate(${x} 30)"><rect class="ex-graph-tag" width="${w}" height="15" rx="7.5"></rect><text class="ex-graph-tag-text" x="${w / 2}" y="11" text-anchor="middle">${text}</text></g>`;
      });
      return html`<g class="ex-graph-node" data-node="${n.id}" data-kind="${n.kind}" data-link="${String(n.from !== undefined)}" transform="translate(${b.x} ${b.y})">
        <rect class="ex-graph-box" width="${b.w}" height="${b.h}" rx="6"></rect>
        <text class="ex-graph-label" x="10" y="21">${fitText(nodeLabel(n), b.w - 24, CHAR_W)}</text>${tags}
        ${flagged.has(n.id) ? html`<circle class="ex-graph-dot" cx="${b.w - 9}" cy="9" r="4"><title>${S.hasProblems}</title></circle>` : ""}</g>`;
    });
    svg.innerHTML = String(
      html`<defs><marker id="${marker}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ex-graph-arrow" d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs><g data-root>${edges}${nodes}</g>`,
    );
    const shape = `${current}:${graph.nodes.length}`;
    if (fitted !== shape) {
      focus = undefined;
      fitted = shape;
      view = { x: 0, y: 0, k: 1 };
      fit();
    }
    place();
    light();
  }

  const nodeAt = (e: Event) => {
    const id = (e.target as Element).closest<SVGElement>("[data-node]")?.dataset.node;
    return id === undefined ? undefined : graph.nodes.find((n) => n.id === id);
  };

  function showTip(node: LineageNode, e: MouseEvent): void {
    const step = statement && stepOf(statement, node);
    tip.innerHTML = String(
      html`<div><strong>${nodeLabel(node)}</strong> <span class="ex-dim">${S.nodeKind[node.kind]}</span></div>
      ${step?.joins.length ? html`<div><span class="ex-dim">${S.joins}</span>${step.joins.slice(0, 4).map((j) => html`<code>${j.type} ${j.target}${j.on ? ` ${S.on} ${j.on}` : ""}</code>`)}</div>` : ""}
      ${step?.filters.length ? html`<div><span class="ex-dim">${S.filters}</span>${step.filters.slice(0, 4).map((f) => html`<code>${f}</code>`)}</div>` : ""}
      ${node.tags.length ? html`<div class="ex-dim">${node.tags.join(", ")}</div>` : ""}`,
    );
    const r = canvas.getBoundingClientRect();
    tip.style.left = `${e.clientX - r.left + 12}px`;
    tip.style.top = `${e.clientY - r.top + 12}px`;
    tip.hidden = false;
  }

  let drag: { x: number; y: number; vx: number; vy: number; moved: boolean } | undefined;
  let moved = false;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
    moved = false;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (drag) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (drag.moved || Math.abs(dx) + Math.abs(dy) >= 4) {
        if (!drag.moved) canvas.setPointerCapture(e.pointerId);
        drag.moved = moved = true;
        tip.hidden = true;
        view = { ...view, x: drag.vx + dx, y: drag.vy + dy };
        place();
        return;
      }
    }
    const node = nodeAt(e);
    if (node) showTip(node, e);
    else tip.hidden = true;
    if (node?.id !== hover?.id) {
      hover = node;
      light();
    }
  });
  const release = () => (drag = undefined);
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerleave", () => {
    tip.hidden = true;
    hover = undefined;
    light();
  });
  canvas.addEventListener("click", (e) => {
    const node = nodeAt(e);
    if (!moved && node?.from !== undefined) onJump(node.from);
  });
  canvas.addEventListener("dblclick", (e) => {
    const node = nodeAt(e);
    focus = node ? lineageOf(graph, node.id) : undefined;
    light();
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.004 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
    },
    { passive: false },
  );
  canvas.addEventListener("keydown", (e) => {
    const pan: Record<string, [number, number]> = { ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP] };
    const step = pan[e.key];
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (step) {
      view = { ...view, x: view.x + step[0], y: view.y + step[1] };
      place();
    } else if (e.key === "+" || e.key === "=") zoomAt(1.2);
    else if (e.key === "-") zoomAt(1 / 1.2);
    else if (e.key === "0") fit();
    else if (e.key === "Escape" && focus) {
      focus = undefined;
      light();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  bar.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>("[data-graph]")?.dataset.graph;
    if (id === "fit") fit();
    else if (id) zoomAt(id === "in" ? 1.2 : 1 / 1.2);
  });
  select.addEventListener("change", () => {
    picked = Number(select.value);
    draw();
  });

  // A graph first drawn while hidden has no size to fit into.
  const Observer = doc.defaultView?.ResizeObserver;
  if (Observer) {
    let sized = false;
    new Observer(() => {
      if (!sized && canvas.clientWidth) fit();
      sized = !!canvas.clientWidth;
    }).observe(canvas);
  }

  return {
    update(next, found, at) {
      outline = next;
      problems = found;
      cursor = at;
      draw();
    },
  };
}
