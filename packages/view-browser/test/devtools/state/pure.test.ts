import { describe, expect, test } from "bun:test";
import { toCurl } from "../../../src/devtools/curl";
import {
  countSinceMark,
  errorsSinceMark,
  filterRows,
  formatSize,
  formatTime,
  grepLines,
  isStuck,
  pendingAge,
  requestsBefore,
  sliceBody,
  splitMatches,
  typeGroup, timingPhases } from "../../../src/devtools/netview";
import { compactUrl, decodeOperations, prettyBody } from "../../../src/devtools/ops";

const e = (id: number, over: Record<string, unknown> = {}) => ({ id, url: `http://x/${id}`, done: true, ...over });

describe("netview", () => {
  const entries = [e(1), e(2, { url: "http://x/IDACall" }), e(3, { done: false, startedAt: 1000 })];
  const base = { text: "", bodyIds: null, mark: null, sinceMark: false, pendingOnly: false, now: 20000, pendingSecs: 10 };

  test("filterRows", () => {
    expect(filterRows(entries, { ...base, text: "idacall" }).map((r) => r.id)).toEqual([2]);
    expect(filterRows(entries, { ...base, bodyIds: new Set([1, 3]) }).map((r) => r.id)).toEqual([1, 3]);
    expect(filterRows(entries, { ...base, mark: { id: 1, ts: 0 }, sinceMark: true }).map((r) => r.id)).toEqual([2, 3]);
    expect(filterRows(entries, { ...base, sinceMark: true }).length).toBe(3);
    expect(filterRows(entries, { ...base, pendingOnly: true }).map((r) => r.id)).toEqual([3]);
  });

  test("pending, marks and links", () => {
    const p = e(1, { done: false, startedAt: 1000 });
    expect(pendingAge(p, 13500)).toBe(12);
    expect(isStuck(p, 13500, 10)).toBe(true);
    expect(isStuck(p, 5000, 10)).toBe(false);
    expect(pendingAge(e(2), 5000)).toBeUndefined();
    expect(countSinceMark([e(1), e(2), e(3)], { id: 1, ts: 0 })).toBe(2);
    expect(countSinceMark([e(1)], null)).toBe(0);
    expect(errorsSinceMark([{ ts: 5, level: "error" }, { ts: 15, level: "error" }, { ts: 20, level: "log" }], { id: 0, ts: 10 })).toBe(1);
    const rows = [e(1, { startedAt: 7000 }), e(2, { startedAt: 9000 }), e(3, { startedAt: 11000 }), e(4)];
    expect(requestsBefore(rows, 10000).map((r) => r.id)).toEqual([2]);
  });

  test("body helpers", () => {
    expect(splitMatches("aXbxc", "x").map((p) => [p.text, p.hit])).toEqual([["a", false], ["X", true], ["b", false], ["x", true], ["c", false]]);
    expect(sliceBody("abcdef", 1, 4)).toEqual({ text: "ef", index: 1, count: 2 });
    expect(sliceBody("abcdef", 9, 4).index).toBe(1);
    expect(sliceBody("", 0).count).toBe(1);
    const r = grepLines(["a", "b", "hit", "c", "d", "e", "f", "hit"].join("\n"), "HIT", 1);
    expect(r.matches).toBe(2);
    expect(r.lines).toEqual(["2: b", "3: hit", "4: c", "--", "7: f", "8: hit"]);
  });

  test("type groups and formats", () => {
    const of = (type?: string) => typeGroup({ id: 1, requestId: "r", method: "GET", url: "u", size: 0, done: true, type });
    expect(["xhr", "fetch", "document", "script", "stylesheet", "image", "font", undefined].map(of)).toEqual(["xhr", "xhr", "doc", "js", "css", "img", "other", "other"]);
    expect([formatSize(12), formatSize(2048), formatSize(3 * 1024 * 1024)]).toEqual(["12 B", "2.0 kB", "3.0 MB"]);
    expect([formatTime(12.6), formatTime(undefined)]).toEqual(["13 ms", ""]);
  });
});

describe("toCurl", () => {
  test("quotes for bash and omits transport headers", () => {
    const cmd = toCurl({ method: "POST", url: "http://x/a", headers: { Host: "x", "Content-Length": "3", Connection: "close", ":path": "/a", Cookie: "k=it's" }, body: "a=1" });
    expect(cmd).toBe("curl 'http://x/a' -X POST -H 'Cookie: k=it'\\''s' --data-raw 'a=1'");
    expect(toCurl({ method: "GET", url: "http://x", headers: {}, body: "" })).toBe("curl 'http://x'");
  });
});

describe("ops", () => {
  const xml =
    '<transaction xsi:type="xsd:Object" xmlns:xsi="http://www.w3.org/2000/10/XMLSchema-instance"><transactionNum>3</transactionNum><operations xsi:type="xsd:List">' +
    '<elem xsi:type="xsd:Object"><operation>ISystemRepositoryOutpost.getConfigurationProperties</operation><values xsi:type="xsd:Object"><scope>GLOBAL</scope><limit>20</limit></values></elem>' +
    '<elem xsi:type="xsd:Object"><operation>IUserOutpost.getCurrentUser</operation><values xsi:type="xsd:Object"></values></elem>' +
    "</operations></transaction>";
  const body = `_transaction=${encodeURIComponent(xml)}`;

  test("decodeOperations", () => {
    expect(decodeOperations(body)).toEqual([
      { operation: "ISystemRepositoryOutpost.getConfigurationProperties", args: "scope=GLOBAL, limit=20" },
      { operation: "IUserOutpost.getCurrentUser", args: "" },
    ]);
    expect(decodeOperations(`<operation>A.b</operation><values><x>${"y".repeat(500)}</x></values>`)[0]!.args.length).toBeLessThanOrEqual(160);
    expect(decodeOperations("7|0|4|https://h/app/|ABC123|be.sofico.silkroad.client.services.ISessionMgmtService|getMilesFabricToken|1|2|3|4|0|")).toEqual([
      { operation: "ISessionMgmtService.getMilesFabricToken", args: "" },
    ]);
    expect(decodeOperations("a=1&b=2")).toEqual([]);
  });

  test("prettyBody", () => {
    const out = prettyBody(body, "application/x-www-form-urlencoded");
    expect(out.startsWith("_transaction=\n<transaction")).toBe(true);
    expect(out).toContain("\n      <operation>IUserOutpost.getCurrentUser</operation>");
    expect(prettyBody('{"a":1}', "application/json")).toBe('{\n  "a": 1\n}');
    expect(prettyBody("{bad", "application/json")).toBe("{bad");
    expect(prettyBody("plain", "text/plain")).toBe("plain");
  });

  test("compactUrl keeps the path and short query values", () => {
    const long = encodeURIComponent("<transaction>" + "x".repeat(80));
    expect(compactUrl(`https://h/app/sc/Loader?dataSource=DTO&isc_tnum=6&_transaction=${long}`)).toBe("/app/sc/Loader?dataSource=DTO&isc_tnum=6&_transaction=…");
    expect(compactUrl("https://h/a/b.js")).toBe("/a/b.js");
    expect(compactUrl("not a url")).toBe("not a url");
  });
});

test("timing phases leave out what did not happen", () => {
  const t = { dnsStart: -1, dnsEnd: -1, connectStart: 2, connectEnd: 12, sslStart: 6, sslEnd: 12, sendStart: 12, sendEnd: 13, receiveHeadersEnd: 40 };
  expect(timingPhases(t, 50)).toEqual([["blocked", 2], ["connect", 4], ["tls", 6], ["send", 1], ["wait", 27], ["receive", 10]]);
  expect(timingPhases(undefined, 50)).toEqual([]);
});
