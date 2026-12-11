import { expect, test } from "bun:test";
import { buildRows, parseQuery, searchRows } from "../../src/settings/model";
import { registerRowExtras } from "../../src/settings/row-extras";

const schema = {
  groups: [
    {
      name: "general",
      fields: [
        { key: "general.port", label: "Port", default: 27610, needsRestart: true, schema: { type: "integer" } },
        { key: "general.logLevel", label: "Log level", default: "info", needsRestart: false, schema: { enum: ["debug", "info"] } },
        { key: "general.hidden", label: "Hidden thing", default: false, needsRestart: false, schema: { type: "boolean" } },
      ],
    },
  ],
};

const values: Record<string, unknown> = { "general.port": 3000, "general.logLevel": "info", "general.hidden": false };
const ctx = { get: (k: string) => values[k], value: (r: { id: string }) => values[r.id] };

test("parseQuery splits free text, @modified and @id", () => {
  expect(parseQuery("Log @modified @id:general.port")).toEqual({ modified: true, id: "general.port", text: "log" });
});

test("free text matches label, description and id", () => {
  const rows = buildRows(schema);
  expect(searchRows(rows, "log", ctx).map((r) => r.id)).toEqual(["general.logLevel"]);
  expect(searchRows(rows, "general.p", ctx).map((r) => r.id)).toEqual(["general.port"]);
  expect(searchRows(rows, "zzz", ctx)).toEqual([]);
});

test("@modified keeps rows that differ from their default", () => {
  const rows = buildRows(schema);
  expect(searchRows(rows, "@modified", ctx).map((r) => r.id)).toEqual(["general.port"]);
});

test("@id picks one row and a when() hides a row from search", () => {
  const off = registerRowExtras({ "general.hidden": { when: () => false } });
  const rows = buildRows(schema);
  expect(searchRows(rows, "@id:general.logLevel", ctx).map((r) => r.id)).toEqual(["general.logLevel"]);
  expect(searchRows(rows, "hidden", ctx)).toEqual([]);
  off();
});
