/** An EXPLAIN PLAN as an indented tree, the costliest step marked (data-ui.md L14-31). */
import { html } from "@kedalion/nocturne/escaping.js";
import { explorerStepsStrings as S } from "@kedalion/strings";

export interface PlanRow {
  id: number;
  parentId: number | null;
  depth: number;
  operation: string;
  options: string | null;
  objectOwner: string | null;
  objectName: string | null;
  cost: number | null;
  cardinality: number | null;
  bytes: number | null;
  accessPredicates: string | null;
  filterPredicates: string | null;
}

const operationOf = (r: PlanRow) => (r.options ? `${r.operation} ${r.options}` : r.operation);
const objectOf = (r: PlanRow) => (r.objectName ? (r.objectOwner ? `${r.objectOwner}.${r.objectName}` : r.objectName) : "");
const num = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
const predicatesOf = (r: PlanRow) => [
  ...(r.accessPredicates ? [`access(${r.accessPredicates})`] : []),
  ...(r.filterPredicates ? [`filter(${r.filterPredicates})`] : []),
];

/** The step with the highest cost, leaving out the root (its cost is the total). */
export function costliestStep(rows: PlanRow[]): number | undefined {
  let best: PlanRow | undefined;
  for (const r of rows) {
    if (r.parentId === null || r.cost === null) continue;
    if (!best || r.cost > (best.cost ?? -1)) best = r;
  }
  return best?.id;
}

/** A fixed-width text plan in the style of DBMS_XPLAN, with the predicates below the table. */
export function planText(rows: PlanRow[]): string {
  const { plan } = S;
  const head = [plan.id, plan.operation, plan.object, plan.rows, plan.bytes, plan.cost];
  const body = rows.map((r) => [String(r.id), `${" ".repeat(r.depth)}${operationOf(r)}`, objectOf(r), num(r.cardinality), num(r.bytes), num(r.cost)]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((cells) => cells[i]!.length)));
  const right = new Set([0, 3, 4, 5]);
  const line = (cells: string[]) => `| ${cells.map((c, i) => (right.has(i) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join(" | ")} |`;
  const rule = "-".repeat(widths.reduce((sum, w) => sum + w + 3, 1));
  const out = [rule, line(head), rule, ...body.map(line), rule];
  const predicates = rows.flatMap((r) => predicatesOf(r).map((p) => `${String(r.id).padStart(3)} - ${p}`));
  if (predicates.length) out.push("", `${S.predicates}:`, ...predicates);
  return out.join("\n");
}

export function planView(rows: PlanRow[]) {
  if (!rows.length) return html`<p class="ex-dim">${S.planEmpty}</p>`;
  const hot = costliestStep(rows);
  const { plan } = S;
  return html`<table class="nc-table ex-plan" aria-label="${S.planTitle}">
    <thead><tr><th class="nc-num-cell">${plan.id}</th><th>${plan.operation}</th><th>${plan.object}</th>
      <th class="nc-num-cell">${plan.rows}</th><th class="nc-num-cell">${plan.bytes}</th><th class="nc-num-cell">${plan.cost}</th></tr></thead>
    <tbody>${rows.map((r) => {
      const predicates = predicatesOf(r).join("\n");
      const title = r.id === hot ? [S.costliest, predicates].filter(Boolean).join("\n") : predicates;
      return html`<tr title="${title}" data-hot="${String(r.id === hot)}">
        <td class="nc-num-cell">${r.id}</td>
        <td style="padding-inline-start:calc(var(--sp-2) + ${r.depth * 16}px)">${operationOf(r)}${predicates ? html`<span class="ex-dim"> *</span>` : ""}</td>
        <td>${objectOf(r)}</td>
        <td class="nc-num-cell">${num(r.cardinality)}</td><td class="nc-num-cell">${num(r.bytes)}</td><td class="nc-num-cell">${num(r.cost)}</td>
      </tr>`;
    })}</tbody></table>`;
}
