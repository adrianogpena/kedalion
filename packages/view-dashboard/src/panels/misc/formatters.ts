import { calendarMiscStrings as S } from "../../strings/calendar-misc";
import type { PanelRenderer } from "../../types";
import { button, h } from "./dom";
import { jsonTool, lineCol, xmlTool, type FormatOp, type FormatResult } from "./format";

export type Kind = "json" | "xml";

export const SAMPLE: Record<Kind, string> = {
  json: '{"z":1,"a":{"y":[1,2],"b":null}}',
  xml: '<a><b id="1">x</b><c/></a>',
};

/** Runs a tool on `text`; the message is the status line (empty after a successful format or minify). */
export function runTool(kind: Kind, op: FormatOp, text: string): { text: string; msg: string; err: boolean } {
  const res: FormatResult = kind === "json" ? jsonTool(text, op) : xmlTool(text, op === "sort" ? "format" : op);
  if (!res.ok) {
    const { line, col } = lineCol(text, res.error.pos);
    const pos = S.atPosition(res.error.pos, line, col);
    return { text, msg: kind === "json" ? S.invalidJson(pos, res.error.reason) : S.invalidXml(pos, res.error.reason), err: true };
  }
  return { text: res.text, msg: op === "validate" ? (kind === "json" ? S.validJson : S.validXml) : "", err: false };
}

export const formatters: PanelRenderer = {
  kind: "formatters",
  mount(body) {
    let kind: Kind = "json";
    const select = h("select", { class: "nc-input", "aria-label": S.formatLabel }, h("option", { value: "json" }, "JSON"), h("option", { value: "xml" }, "XML"));
    const area = h("textarea", { class: "nc-input cm-edit", "aria-label": S.input, spellcheck: "false" });
    area.value = SAMPLE.json;
    const status = h("div", { role: "status", "data-fmt-msg": "" });
    const sort = button(S.sortKeys, () => run("sort"));
    const run = (op: FormatOp): void => {
      const r = runTool(kind, op, area.value);
      area.value = r.text;
      status.textContent = r.msg;
      status.className = r.err ? "cm-crit" : "cm-ok";
    };
    select.addEventListener("change", () => {
      kind = select.value === "xml" ? "xml" : "json";
      sort.hidden = kind === "xml";
      area.value = SAMPLE[kind];
      status.textContent = "";
    });
    body.replaceChildren(
      h("div", { class: "cm-toolbar" }, select, button(S.format, () => run("format")), button(S.minify, () => run("minify")), button(S.validate, () => run("validate")), sort),
      h("div", { class: "cm-formbody" }, area, status),
    );
    return { update() {}, destroy: () => body.replaceChildren() };
  },
};
