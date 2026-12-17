import { describe, expect, test } from "bun:test";
import { locate, parseKey, waitActionable } from "../../src/ext/g9";
import { pagePair } from "./page-fake";

const cand = (i: number, text: string, tag = "button") => ({ i, tag, text, texts: [text], x: 1, y: 1 });

const rejects = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => {
  try {
    await p;
  } catch (e: any) {
    return { code: e.code, message: e.message };
  }
  throw new Error("did not reject");
};

describe("locate", () => {
  test("text: exact match wins and returns ref and description", async () => {
    const p = pagePair((b) => (b.startsWith("kd.cands") ? [cand(0, "Save all"), cand(1, "Save")] : undefined));
    const el = await locate(p.session, { text: "save" });
    expect(el).toEqual({ ref: "e2", desc: 'button "OK"' });
  });

  test("text: several exact hits are ambiguous with refs", async () => {
    const p = pagePair((b) => (b.startsWith("kd.cands") ? [cand(0, "Save"), cand(1, "Save")] : b.startsWith("kd.sameLink") ? false : undefined));
    const e = await rejects(locate(p.session, { text: "Save" }));
    expect(e.code).toBe("ambiguous");
    expect(e.message).toBe('"Save" is ambiguous (2 exact matches); pass a ref:\ne1 button "Save"\ne2 button "Save"');
  });

  test("text: hits to one link count as one", async () => {
    const p = pagePair((b) => (b.startsWith("kd.cands") ? [cand(0, "Docs", "a"), cand(1, "Docs", "a")] : b.startsWith("kd.sameLink") ? true : undefined));
    expect((await locate(p.session, { text: "Docs" })).ref).toBe("e1");
  });

  test("none: not_found text with scope", async () => {
    const p = pagePair((b) => (b.startsWith("kd.cands") ? [] : undefined));
    const e = await rejects(locate(p.session, { text: "Nope", scope: "#box" }));
    expect(e).toEqual({ code: "not_found", message: 'No visible element matches "Nope" inside scope "#box". Use browser_snapshot to see what is on the page.' });
  });

  test("ref: bad syntax and unknown ref", async () => {
    const p = pagePair((b) => (b.startsWith("!!kd.byRef") ? false : undefined));
    expect(await rejects(locate(p.session, { ref: "x1" }))).toEqual({ code: "invalid_args", message: 'Bad ref "x1"; refs look like e12.' });
    expect((await rejects(locate(p.session, { ref: "e9" }))).message).toBe("Unknown ref e9: refs are reset by browser_snapshot and navigation. Take a new snapshot.");
  });

  test("selector and grid cell use the page library", async () => {
    const p = pagePair((b) => (b.startsWith("kd.findSelector") ? { ref: "e4" } : b.startsWith("kd.cellOf") ? { ref: "e7" } : undefined));
    expect((await locate(p.session, { selector: "#a" })).ref).toBe("e4");
    expect((await locate(p.session, { row: "Row 1", grid: "#g", col: "Name" })).ref).toBe("e7");
    expect(p.bodies.some((b) => b === 'kd.cellOf("#g", "Row 1", "Name")')).toBe(true);
  });

  test("label uses field candidates, icon uses icon candidates", async () => {
    const p = pagePair((b) => (b.startsWith("kd.cands") ? [cand(2, "Name", "input"), cand(3, "plus", "img")] : undefined));
    await locate(p.session, { label: "Name" }, { kind: "field" });
    await locate(p.session, { icon: "plus" }, {});
    expect(p.bodies.filter((b) => b.startsWith("kd.cands")).map((b) => b.split(",")[0])).toEqual(['kd.cands("field"', 'kd.cands("icon"']);
  });

  test("target fills only the locator the call did not give", async () => {
    const targets = { get: (o: string, n: string) => (o === "https://example.test/" && n === "ok" ? { selector: "#ok", text: null } : undefined) };
    const p = pagePair((b) => (b.startsWith("kd.findSelector") ? { ref: "e5" } : undefined));
    expect((await locate(p.session, { target: "ok" }, { targets })).ref).toBe("e5");
    const q = pagePair((b) => (b.startsWith("kd.findSelector") ? { ref: "e5" } : undefined));
    expect((await locate(q.session, { target: "ok", ref: "e2" }, { targets })).ref).toBe("e2");
    expect(await rejects(locate(p.session, { target: "gone" }, { targets }))).toEqual({
      code: "not_found",
      message: 'No saved target "gone" for https://example.test/. Use browser_target list.',
    });
  });
});

describe("waitActionable", () => {
  test("returns the centre once actionable", async () => {
    const p = pagePair();
    expect(await waitActionable(p.session, { ref: "e1", desc: "x" }, 500)).toEqual({ x: 10, y: 20 });
  });

  test("not_actionable names the cover and the wait", async () => {
    const p = pagePair((b) => (b.startsWith("kd.probe") ? { reason: 'covered by div "Loading"' } : undefined));
    const e = await rejects(waitActionable(p.session, { ref: "e1", desc: 'button "Save"' }, 150));
    expect(e).toEqual({ code: "not_actionable", message: 'button "Save" is covered by div "Loading" (waited 150ms)' });
  });
});

describe("parseKey", () => {
  test("names, chords and unknown", () => {
    expect(parseKey("Tab")).toMatchObject({ key: "Tab", vk: 9, modifiers: 0 });
    expect(parseKey("Shift+Tab")).toMatchObject({ modifiers: 8 });
    expect(parseKey("Control+A")).toMatchObject({ key: "a", code: "KeyA", modifiers: 2, commands: ["selectAll"] });
    expect(parseKey("Enter")?.text).toBe("\r");
    expect(parseKey("Bogus")).toBeUndefined();
    expect(parseKey("Hyper+A")).toBeUndefined();
  });
});
