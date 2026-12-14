import { afterEach, describe, expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { sqlDiagnostics, sqlFormatOptions } from "../../src/sql/editor";
import { createXmlQueryFeature } from "../../src/sql/xml";
import type { TextContext, TextFeature, TextFeatureHandle } from "../../src/text/seams";
import type { ExplorerState } from "../../src/types";

useDom();

let handle: TextFeatureHandle | undefined;
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  document.body.replaceChildren();
});

const TWO = `<queries>
  <query name="ids"><statement><![CDATA[select id from a]]></statement></query>
  <query name="rows"><statement>select * from b where id = {id}</statement></query>
</queries>`;

function setup(xml: string) {
  const root = document.createElement("div");
  root.className = "ex-text";
  const raw = document.createElement("div");
  raw.className = "ex-ed";
  const bottom = document.createElement("div");
  root.append(raw, bottom);
  document.body.append(root);
  const text = signal(xml);
  const sql: TextFeature = { id: "sql", matches: () => true, mount: () => ({ destroy() {} }) };
  const state = { deps: { setting: () => undefined } } as unknown as ExplorerState;
  const buffer = { ref: signal({ project: "p", path: "q.xml" }), text, status: signal("ready"), meta: signal({}), edit: (v: string) => text.set(v) };
  handle = createXmlQueryFeature(state, sql).mount({ tabId: "t1", buffer, bottom: { el: bottom, open: () => {} }, refresh: () => {} } as unknown as TextContext);
  const view = () => EditorView.findFromDOM(root.querySelector<HTMLElement>(".ex-xml .cm-editor")!)!;
  const value = () => view().state.doc.toString();
  const type = (from: string, to: string) => {
    const at = value().indexOf(from);
    view().dispatch({ changes: { from: at, to: at + from.length, insert: to } });
  };
  const action = (id: string) => handle!.actions!().find((a) => a.id === id)!.run();
  const pick = (i: string) => root.querySelector<HTMLElement>(`[data-pick="${i}"]`)!.click();
  return { root, text, view, value, type, action, pick };
}

describe("xml query views", () => {
  test("combined view writes each block back and undoing restores the bytes", () => {
    const s = setup(TWO);
    expect(s.value()).toContain("-- ==== ids ====\nselect id from a;");
    s.type("from a", "from c");
    expect(s.text.get()).toBe(TWO.replace("from a", "from c"));
    s.type("from c", "from a");
    expect(s.text.get()).toBe(TWO);
  });

  test("one statement view edits only its range", () => {
    const s = setup(TWO);
    s.pick("1");
    expect(s.value()).toBe("select * from b where id = {id}");
    s.type("= {id}", "< 2");
    expect(s.text.get()).toBe(TWO.replace("= {id}", "&lt; 2"));
  });

  test("merge view is read-only and chains the statements", () => {
    const s = setup(TWO);
    s.action("sql.merge");
    expect(s.value()).toContain("(SELECT id FROM (select id from a) WHERE ROWNUM = 1)");
    expect(s.view().state.readOnly).toBe(true);
  });

  test("SQL view off shows the XML editor; a plain XML file has no actions", () => {
    const s = setup(TWO);
    s.action("sql.view");
    expect(s.root.hasAttribute("data-xml-view")).toBe(false);
    s.text.set("<other/>");
    expect(handle!.actions!()).toEqual([]);
  });
});

describe("sql editor", () => {
  test("lint problems become diagnostics with messages", () => {
    const [first] = sqlDiagnostics("select 1 from a where x = null");
    expect(first!.severity).toBe("error");
    expect(first!.message).toContain("IS NULL");
  });

  test("format options follow data.sql.format.*", () => {
    const options = sqlFormatOptions(<T,>(key: string) => (key === "data.sql.format.keywordCase" ? "lower" : undefined) as T);
    expect(options.keywordCase).toBe("lower");
    expect(options.indent).toBe(2);
  });
});
