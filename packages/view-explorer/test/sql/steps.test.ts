import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { costliestStep, type PlanRow, planText } from "../../src/sql/plan";
import { bySeverity, problemMessage } from "../../src/sql/problems";

useDom();

let S: typeof import("../../src/sql/steps");
beforeAll(async () => {
  S = await import("../../src/sql/steps");
});
afterEach(() => document.body.replaceChildren());

const plan = (id: number, parentId: number | null, depth: number, cost: number | null): PlanRow => ({
  id,
  parentId,
  depth,
  cost,
  operation: "TABLE ACCESS",
  options: "FULL",
  objectOwner: "APP",
  objectName: "T",
  cardinality: 1,
  bytes: 10,
  accessPredicates: id === 2 ? "ID=1" : null,
  filterPredicates: null,
});

const SQL = "select * from a where x = {1}\n/*%JS=result = {2} != ''%*/ and y = {2}\nand z = null and w = {1}";

function panel(sql = SQL) {
  const memory = S.stepsMemory();
  const jumps: number[] = [];
  const p = S.mountSteps(document, { memory, onJump: (from) => void jumps.push(from), onClose: () => {} });
  document.body.append(p.el);
  p.update(S.analyse(sql), 0);
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => p.el.querySelector<T>(selector)!;
  const all = (selector: string) => [...p.el.querySelectorAll<HTMLElement>(selector)];
  return { p, memory, jumps, $, all };
}

describe("plan", () => {
  const rows = [plan(0, null, 0, 90), plan(1, 0, 1, 5), plan(2, 1, 2, 40)];

  test("marks the costliest step below the root", () => {
    expect(costliestStep(rows)).toBe(2);
  });

  test("the text plan indents by depth and lists predicates", () => {
    const text = planText(rows);
    expect(text).toContain("|   TABLE ACCESS FULL |");
    expect(text).toContain("  2 - access(ID=1)");
  });
});

describe("steps panel", () => {
  test("problems are listed most severe first, with braces kept in messages", () => {
    const { problems } = S.analyse(SQL);
    expect(bySeverity(problems)[0]!.severity).toBe("error");
    expect(problemMessage({ code: "paramGap", severity: "info", from: 0, to: 0, statement: 0, params: { n: "3" } })).toBe("Parameter {3} is skipped in the numbering");
  });

  test("the parameters tab counts uses and writes typed values into the memory", () => {
    const s = panel();
    s.p.select("params");
    expect(s.all(".ex-param > button").map((b) => b.textContent!.replace(/\s+/g, ""))).toEqual(["{1}2uses0guarded2unguarded", "{2}2uses1guarded0unguarded"]);
    s.$('[data-step-act="param"][data-n="1"]').click();
    const input = s.$<HTMLInputElement>('input[data-value="1"]');
    input.value = "7";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(s.memory.values).toEqual({ 1: "7" });
  });

  test("the tab, hidden severities and filter stay in the memory", () => {
    const s = panel();
    s.$('[data-tab="problems"]').click();
    s.$('[data-severity="error"]').click();
    expect(s.memory.tab).toBe("problems");
    expect([...s.memory.hidden]).toEqual(["error"]);
    s.$('[data-tab="steps"]').click();
    const filter = s.$<HTMLInputElement>("[data-filter]");
    filter.value = "nothing";
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    expect(s.memory.filter).toBe("nothing");
    expect(s.all(".ex-step")).toHaveLength(0);
  });
});
