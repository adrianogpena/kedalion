import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setBrowserService } from "../../src/holder";
import { bodyOf, evalValue, fakeService, fakeSession, rec, runWith, stores, tmp } from "./helpers";

afterEach(() => setBrowserService(undefined));

const page = (md: string, extra: Record<string, unknown> = {}) =>
  fakeSession((method, p) => {
    if (method !== "Runtime.evaluate") return {};
    const e = bodyOf(p.expression);
    if (e.includes("kd.markdown(")) return evalValue({ title: "Doc", url: "https://example.test/doc", markdown: md });
    if (e.includes("kd.challenge()")) return evalValue(extra.challenge ?? null);
    if (e.includes("kd.grids(")) return evalValue(extra.grids ?? { grids: [{ name: "#g", headers: ["State", "Error"], rows: [["Done", ""], ["Failed", "boom"]], cols: 2 }], skipped: [] });
    return evalValue(null);
  });

describe("browser_extract markdown", () => {
  test("head, content and the paging tail with offset", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], session: page("a".repeat(1200)) });
    const s = stores();
    const first = (await runWith(s, "browser_extract", { maxChars: 500 })).text as string;
    expect(first.startsWith("Title: Doc\nURL: https://example.test/doc\n\n")).toBe(true);
    expect(first).toContain("... [chars 0-500 of 1200] pass offset=500 for the next part, or saveTo=<file> for all of it");
    const next = (await runWith(s, "browser_extract", { maxChars: 500, offset: 1000 })).text as string;
    expect(next.endsWith(`${"a".repeat(200)}`)).toBe(true);
    expect(next).not.toContain("pass offset");
  });

  test("empty content and the bot-check line", async () => {
    const f = fakeService({ tabs: [rec({ id: "t1" })], session: page("", { challenge: "Cloudflare" }) });
    const r = (await runWith(stores(), "browser_extract", {})).text as string;
    expect(r).toContain("(no content found; try main=false or a scope)");
    expect(r).toContain("Bot check: the page shows a Cloudflare check");
    expect(f.notified).toEqual([{ tab: "t1", reason: "bot" }]);
  });

  test("main defaults to true, scope and frames switch it off", async () => {
    const s = page("x");
    fakeService({ tabs: [rec({ id: "t1" })], session: s, frames: [{ id: "f1", url: "https://frame.test/" }] });
    await runWith(stores(), "browser_extract", {});
    await runWith(stores(), "browser_extract", { scope: "#a" });
    await runWith(stores(), "browser_extract", { frame: "1" });
    const calls = s.calls.map((c) => bodyOf(c.params?.expression)).filter((e) => e.includes("kd.markdown("));
    expect(calls[0]).toContain('kd.markdown(null, true)');
    expect(calls[1]).toContain('kd.markdown("#a", false)');
    expect(calls[2]).toContain("kd.markdown(null, false)");
  });

  test("saveTo writes title, source and markdown; a relative path is invalid_args", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], session: page("# Hi") });
    const file = join(tmp(), "sub", "out.md");
    const r = await runWith(stores(), "browser_extract", { saveTo: file });
    expect(r).toContain(`Saved 4 chars of Markdown to ${file}`);
    expect(readFileSync(file, "utf8")).toBe("# Doc\n\nSource: https://example.test/doc\n\n# Hi\n");
    await expect(runWith(stores(), "browser_extract", { saveTo: "rel.md" })).rejects.toMatchObject({ code: "invalid_args", message: "Pass an absolute path, not rel.md" });
  });

  test("a scope without a match is not_found", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], session: fakeSession((m) => (m === "Runtime.evaluate" ? evalValue({ error: "No container matches scope: #z" }) : {})) });
    await expect(runWith(stores(), "browser_extract", { scope: "#z" })).rejects.toMatchObject({ code: "not_found", message: "No container matches scope: #z" });
  });
});

describe("browser_extract grid", () => {
  test("returns TSV with the header row, or saves it", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], session: page("") });
    const r = (await runWith(stores(), "browser_extract", { grid: true })) as string;
    expect(r).toContain("Grid #g (2 rows x 2 cols)");
    expect(r).toContain("State\tError");
    expect(r).toContain("Failed\tboom");
    const file = join(tmp(), "g.tsv");
    const saved = await runWith(stores(), "browser_extract", { grid: true, saveTo: file });
    expect(saved).toContain(`to ${file}`);
    expect(readFileSync(file, "utf8")).toContain("Failed\tboom");
  });

  test("minRows and the whole-page default reach the page", async () => {
    const s = page("");
    fakeService({ tabs: [rec({ id: "t1" })], session: s });
    await runWith(stores(), "browser_extract", { grid: true, minRows: 1 });
    await runWith(stores(), "browser_extract", { grid: true, scope: "#g" });
    const calls = s.calls.map((c) => bodyOf(c.params?.expression)).filter((e) => e.includes("kd.grids("));
    expect(calls[0]).toContain("kd.grids(null, false, 1)");
    expect(calls[1]).toContain('kd.grids("#g", false, null)');
  });
});

describe("browser_extract recipe", () => {
  const fields = [
    { name: "title", selector: "h1" },
    { name: "price", selector: ".price", attr: "text" },
    { name: "tags", selector: ".tag", all: true },
    { name: "owner", label: "Owner", attr: "value" },
    { name: "note", target: "notes" },
  ];

  const recipeSession = (values: Record<string, unknown>) =>
    fakeSession((method, p) => {
      if (method !== "Runtime.evaluate") return {};
      const e = bodyOf(p.expression);
      if (e.includes("title: document.title")) return evalValue({ title: "Item", url: "https://example.test/item" });
      if (e.includes("kd.cands(")) return evalValue([{ i: 0, text: "Owner", texts: ["Owner"], tag: "input" }, { i: 1, text: "Other", texts: ["Other"], tag: "input" }]);
      for (const key of Object.keys(values)) if (e.includes(`.${key}`) || e.includes(`"${key}"`) || e.includes(`'${key}'`)) return evalValue(values[key]);
      if (e.includes("querySelectorAll(\"h1\")")) return evalValue(values.h1);
      if (e.includes("kd.last")) return evalValue(values.owner);
      return evalValue(null);
    });

  test("reads the fields, keeps field order, lists missing ones", async () => {
    const s = stores();
    s.extractors.put("https://example.test", "item", JSON.stringify(fields));
    s.targets.set("https://example.test", "notes", { selector: "#notes" });
    const session = fakeSession((method, p) => {
      if (method !== "Runtime.evaluate") return {};
      const e = bodyOf(p.expression);
      if (e.includes("title: document.title")) return evalValue({ title: "Item", url: "https://example.test/item" });
      if (e.includes("kd.cands(")) return evalValue([{ i: 3, text: "Owner", texts: ["Owner"], tag: "input" }]);
      if (e.includes('"h1"')) return evalValue("Widget");
      if (e.includes('".price"')) return evalValue(null);
      if (e.includes('".tag"')) return evalValue(["a", "b"]);
      if (e.includes("[3].map") || e.includes("[3]")) return evalValue("ann");
      if (e.includes('"#notes"')) return evalValue(null);
      return evalValue(null);
    });
    fakeService({ tabs: [rec({ id: "t1", url: "https://example.test/item" })], session });
    const r = (await runWith(s, "browser_extract", { recipe: "item" })).text as string;
    expect(r.startsWith("Title: Item\nURL: https://example.test/item\n\n{")).toBe(true);
    const json = JSON.parse(r.slice(r.indexOf("{"), r.lastIndexOf("}") + 1));
    expect(Object.keys(json)).toEqual(["title", "price", "tags", "owner", "note"]);
    expect(json).toEqual({ title: "Widget", price: null, tags: ["a", "b"], owner: "ann", note: null });
    expect(r.endsWith("Missing: price, note (the page may have changed; fix it with browser_extractor set)")).toBe(true);
    const sel = session.calls.map((c) => bodyOf(c.params?.expression)).find((e) => e.includes('".tag"'))!;
    expect(sel).toContain("const all = true");
    const own = session.calls.map((c) => bodyOf(c.params?.expression)).find((e) => e.includes("[3]"))!;
    expect(own).toContain('const attr = "value"');
  });

  test("all and the 1000 character cut are applied in the page script", async () => {
    const s = stores();
    s.extractors.put("https://example.test", "x", JSON.stringify([{ name: "a", selector: "p", all: true }]));
    const session = recipeSession({});
    fakeService({ tabs: [rec({ id: "t1", url: "https://example.test/item" })], session });
    await runWith(s, "browser_extract", { recipe: "x" });
    const script = session.calls.map((c) => bodyOf(c.params?.expression)).find((e) => e.includes('"p"'))!;
    expect(script).toContain("slice(0, 200)");
    expect(script).toContain("v.slice(0, 1000) + ' [cut]'");
  });

  test("unknown name and a name of another origin", async () => {
    const s = stores();
    s.extractors.put("https://other.test", "theirs", JSON.stringify([{ name: "a", selector: "p" }]));
    fakeService({ tabs: [rec({ id: "t1", url: "https://example.test/item" })], session: recipeSession({}) });
    await expect(runWith(s, "browser_extract", { recipe: "nope" })).rejects.toMatchObject({
      code: "not_found",
      message: 'No extractor "nope" for https://example.test. Use browser_extractor list.',
    });
    await expect(runWith(s, "browser_extract", { recipe: "theirs" })).rejects.toMatchObject({
      code: "invalid_args",
      message: 'Extractor "theirs" belongs to https://other.test, the tab is on https://example.test',
    });
  });

  test("paging and saveTo work on the JSON", async () => {
    const s = stores();
    s.extractors.put("https://example.test", "x", JSON.stringify([{ name: "a", selector: "h1" }]));
    fakeService({ tabs: [rec({ id: "t1", url: "https://example.test/item" })], session: recipeSession({ h1: "A".repeat(900) }) });
    const paged = (await runWith(s, "browser_extract", { recipe: "x", maxChars: 500 })).text as string;
    expect(paged).toContain("pass offset=500 for the next part");
    const file = join(tmp(), "r.json");
    const saved = await runWith(s, "browser_extract", { recipe: "x", saveTo: file });
    expect(saved).toContain(`chars of JSON to ${file}`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveProperty("a");
  });
});
