import { describe, expect, test } from "bun:test";
import type { CdpSession } from "@kedalion/cdp";
import { compactUrl, decodeOperations, STATIC_TYPES, summarizeRequest } from "../../src/decoders";
import {
  ambiguousMessage,
  badRefMessage,
  describeEval,
  formatEffect,
  frameLabel,
  matchCandidates,
  notActionableMessage,
  notFoundMessage,
  resolveFrame,
  runtimeEval,
  unknownRefMessage,
  type Candidate,
} from "../../src/ext/g7";

const cand = (ref: string, texts: string[], href?: string): Candidate => ({ ref, desc: `<a> ${texts[0]}`, texts, ...(href ? { href } : {}) });

describe("candidates", () => {
  test("exact beats contains, normalised", () => {
    const r = matchCandidates("Save:", [cand("e1", ["Save as"]), cand("e2", ["  SAVE "])]);
    expect(r?.tier).toBe("exact");
    expect(r?.hits.map((h) => h.ref)).toEqual(["e2"]);
  });
  test("contains tier and none", () => {
    expect(matchCandidates("sav", [cand("e1", ["Save as"])])?.tier).toBe("contains");
    expect(matchCandidates("zzz", [cand("e1", ["Save"])])).toBeNull();
    expect(matchCandidates("", [cand("e1", ["Save"])])).toBeNull();
  });
  test("same href counts once", () => {
    const r = matchCandidates("docs", [cand("e1", ["docs"], "/d"), cand("e2", ["docs"], "/d"), cand("e3", ["docs"], "/x")]);
    expect(r?.hits.map((h) => h.ref)).toEqual(["e1", "e3"]);
  });
  test("messages", () => {
    const hits = Array.from({ length: 10 }, (_, i) => ({ ref: `e${i + 1}`, desc: "<a> x" }));
    const m = ambiguousMessage("x", "exact", hits);
    expect(m.split("\n")[0]).toBe('"x" is ambiguous (10 exact matches); pass a ref:');
    expect(m).toContain("e8 <a> x");
    expect(m).not.toContain("e9 ");
    expect(m.endsWith("... 2 more")).toBe(true);
    expect(notFoundMessage("a")).toBe('No visible element matches "a". Use browser_snapshot to see what is on the page.');
    expect(notFoundMessage("a", "#s")).toContain('inside scope "#s"');
    expect(badRefMessage("x")).toBe('Bad ref "x"; refs look like e12.');
    expect(unknownRefMessage("e3")).toContain("Unknown ref e3");
    expect(notActionableMessage("<b> Go", "covered by <div> Loading", 5000)).toBe("<b> Go is covered by <div> Loading (waited 5000ms)");
  });
});

describe("effect", () => {
  test("empty effect", () => {
    expect(formatEffect({ appeared: [], disappeared: [], requests: 0, consoleErrors: [], newTabs: [] })).toBe("Requests started: 0");
  });
  test("full effect with caps", () => {
    const long = "x".repeat(80);
    const text = formatEffect({
      focus: { desc: "<input> Name", value: "ab" },
      appeared: ["a", "b", "c", "d", "e", "f", "g", long],
      disappeared: ["z"],
      requests: 2,
      consoleErrors: ["boom", "boom", "e2", "e3", "e4"],
      newTabs: [{ id: "t2", url: "https://a.b/", active: true }, { id: "t3", url: "https://c.d/", active: false }],
      dialog: { kind: "alert", message: "hi" },
    });
    const lines = text.split("\n");
    expect(lines[0]).toBe('Focus: <input> Name = "ab"');
    expect(lines[1]).toBe('Appeared: "a", "b", "c", "d", "e", "f" (+2 more)');
    expect(lines[2]).toBe('Disappeared: "z"');
    expect(lines[3]).toBe("Requests started: 2");
    expect(lines[4]).toBe("Console errors (5): boom x2 | e2 | e3");
    expect(lines[5]).toBe("New tab t2 (now the active tab): https://a.b/");
    expect(lines[6]).toBe("New tab t3: https://c.d/");
    expect(lines[7]).toBe('Dialog open: alert "hi"');
    expect(formatEffect({ appeared: [long], disappeared: [], requests: 0, consoleErrors: [], newTabs: [] })).toContain(`"${"x".repeat(59)}..."`);
  });
});

describe("eval", () => {
  test("describeEval", () => {
    expect(describeEval({ result: { value: 3 } })).toEqual({ ok: true, text: "3", value: 3 });
    expect(describeEval({ result: { type: "object", description: "Object" } }).text).toBe("Object");
    expect(describeEval({ exceptionDetails: { exception: { description: "Error: x" } } })).toEqual({ ok: false, text: "Error: x" });
  });
  test("runtimeEval by value and context", async () => {
    const calls: [string, any][] = [];
    const session: CdpSession = {
      on: () => () => {},
      send: async (method: string, params?: any) => {
        calls.push([method, params]);
        if (method === "Runtime.evaluate") return { result: { objectId: "o1", type: "object" } };
        return { result: { value: { a: 1 } } };
      },
    };
    const r = await runtimeEval(session, "x", { returnByValue: true, contextId: 7 });
    expect(describeEval(r).value).toEqual({ a: 1 });
    expect(calls[0]![1].contextId).toBe(7);
    expect(calls[0]![1].userGesture).toBe(true);
    expect(calls[1]![0]).toBe("Runtime.callFunctionOn");
  });
  test("runtimeEval timeout", async () => {
    const session: CdpSession = { on: () => () => {}, send: () => new Promise(() => {}) };
    const err: any = await runtimeEval(session, "x", { timeoutMs: 30 }).catch((e) => e);
    expect(err.code).toBe("timeout");
    expect(err.kind).toBe("internal");
    expect(err.message).toBe("The page did not answer within 0.03s (it may be busy or paused at a breakpoint)");
  });
});

describe("frames", () => {
  const frames = [
    { id: "f1", url: "https://1449cqyabcdef.example.com/_ctx_abc/test-library-1#top" },
    { id: "f2", url: "https://other.example.org/page" },
    { id: "f3", url: "https://other.example.net/page2" },
  ];
  test("label", () => {
    expect(frameLabel(frames[0]!.url)).toBe("1449cqyabc…/test-library-1#top");
    expect(frameLabel("not a url")).toBe("not a url");
  });
  test("resolve by number and part", () => {
    expect(resolveFrame(frames, "2", "t1").id).toBe("f2");
    expect(resolveFrame(frames, "LIBRARY", "t1").id).toBe("f1");
  });
  test("not found and ambiguous", () => {
    const nf: any = (() => { try { resolveFrame(frames, "zzz", "t1"); } catch (e) { return e; } })();
    expect(nf.code).toBe("not_found");
    expect(nf.message).toBe('No iframe matches "zzz". Cross-origin iframes of tab t1:\n1. 1449cqyabc…/test-library-1#top\n2. other…/page\n3. other…/page2');
    const am: any = (() => { try { resolveFrame(frames, "other", "t1"); } catch (e) { return e; } })();
    expect(am.code).toBe("ambiguous");
    expect(am.message).toContain('Several iframes match "other":\n2. other…/page\n3. other…/page2');
  });
});

describe("decoders", () => {
  test("GWT-RPC", () => {
    const body = "7|0|5|https://x/app/|STRONG|com.acme.FooService|getBar|java.lang.String/1|1|2|3|4|1|5|x|";
    expect(decodeOperations("https://x/rpc", body)).toEqual(["FooService.getBar"]);
    expect(summarizeRequest("https://x/app/rpc", body)).toBe("rpc: FooService.getBar");
  });
  test("SmartGWT XML in form body", () => {
    const xml = "<transaction><operations><elem><operation>fetch</operation><values><id>5</id><name>a b</name></values></elem><elem><operation>update</operation></elem></operations></transaction>";
    const body = `_transaction=${encodeURIComponent(xml)}&other=1`;
    expect(decodeOperations("https://x/IDACall", body)).toEqual(["fetch(id=5, name=a b)", "update"]);
    expect(summarizeRequest("https://x/IDACall?a=1", body)).toBe("IDACall: fetch +1");
  });
  test("args cut at 160 and no operations", () => {
    const xml = `<operation>op</operation><values><v>${"y".repeat(300)}</v></values>`;
    const [d] = decodeOperations("u", xml);
    expect(d!.length).toBe("op()".length + 160);
    expect(decodeOperations("u", undefined)).toEqual([]);
    expect(decodeOperations("u", "hello")).toEqual([]);
    expect(summarizeRequest("https://x/a", "{}")).toBe("");
  });
  test("compact URL", () => {
    expect(compactUrl("https://h/a/b?x=1&t=" + "z".repeat(41))).toBe("/a/b?x=1&t=...");
    expect(compactUrl("https://h/a/b?t=" + "z".repeat(40))).toBe("/a/b?t=" + "z".repeat(40));
    expect(compactUrl("https://h/p")).toBe("/p");
    expect(compactUrl("nope")).toBe("nope");
  });
  test("static types", () => {
    expect(STATIC_TYPES).toContain("texttrack");
    expect(STATIC_TYPES).not.toContain("xhr");
    expect(STATIC_TYPES).not.toContain("fetch");
  });
});
