import { describe, expect, test } from "bun:test";
import { applyAll, applyFix, checkUrl, isLanguageCode, kindOf, parseCheck, parseLanguages } from "../../src/spellcheck/model";
import { spellcheckKind, spellcheckSource } from "../../src/spellcheck/sources";
import { createTestSourceCtx } from "../../src/testing";

const source = "nos vai ao cinema, teh cat";
const body = {
  language: { code: "pt-BR", detectedLanguage: { code: "pt-BR" } },
  matches: [
    { message: "Agreement", offset: 0, length: 7, replacements: [{ value: "nós vamos" }, { value: "nos vamos" }], rule: { id: "X", category: { id: "GRAMMAR" } } },
    { message: "Typo", offset: 19, length: 3, replacements: [{ value: "the" }], rule: { id: "MORFOLOGIK_RULE_EN_US", category: { id: "TYPOS" } } },
    { message: "out of range", offset: 99, length: 3, replacements: [], rule: { id: "Y", category: { id: "GRAMMAR" } } },
  ],
};

describe("spellcheck model", () => {
  test("parseCheck maps matches and drops out-of-range ones", () => {
    const r = parseCheck(body, source)!;
    expect(r.language).toBe("pt-BR");
    expect(r.issues.map((i) => [i.kind, i.text, i.fix])).toEqual([["grammar", "nos vai", "nós vamos"], ["spelling", "teh", "the"]]);
    expect(r.issues[0]!.alternatives).toEqual(["nos vamos"]);
    expect(parseCheck({}, "a")).toBeUndefined();
  });

  test("applyFix shifts later offsets and drops overlaps", () => {
    const { issues } = parseCheck(body, source)!;
    const next = applyFix(source, issues, issues[0]!);
    expect(next.text).toBe("nós vamos ao cinema, teh cat");
    expect(next.text.slice(next.issues[0]!.offset, next.issues[0]!.offset + 3)).toBe("teh");
    const overlap = { ...issues[1]!, offset: 4, text: "vai" };
    expect(applyFix(source, [issues[0]!, overlap], issues[0]!).issues).toEqual([]);
  });

  test("applyAll applies every best fix right to left and skips overlaps", () => {
    expect(applyAll(source, parseCheck(body, source)!.issues)).toBe("nós vamos ao cinema, the cat");
    const a = { kind: "grammar" as const, offset: 0, text: "abcd", fix: "X", alternatives: [], reason: "" };
    const b = { ...a, offset: 2, text: "cdef", fix: "Y" };
    expect(applyAll("abcdef", [a, b])).toBe("abY");
  });

  test("languages, kinds, urls", () => {
    expect(parseLanguages("de-DE | Deutsch\nfr\nbad code | x\nen-US | Dup\n").map((x) => [x.code, x.label])).toEqual([["en-US", "English"], ["de-DE", "Deutsch"], ["fr", "fr"]]);
    expect(isLanguageCode("auto") && isLanguageCode("pt-BR") && !isLanguageCode("x; y")).toBe(true);
    expect(kindOf("CONFUSED_WORDS", "A")).toBe("semantic");
    expect(kindOf("TYPOGRAPHY", "A")).toBe("style");
    expect(kindOf("X", "HUNSPELL_RULE")).toBe("spelling");
    expect(checkUrl("http://localhost:8081/v2/")).toBe("http://localhost:8081/v2/check");
    expect(checkUrl("file:///x")).toBeUndefined();
  });
});

describe("spellcheck source", () => {
  const check = (ctx: ReturnType<typeof createTestSourceCtx>, payload: unknown, languages = "") => spellcheckSource.actions!.check!(payload, { languages }, ctx) as Promise<any>;
  const withServer = (server: string, fetch?: (url: string, init?: RequestInit) => Response) => createTestSourceCtx({ settings: { spellcheck: { server } }, fetch });

  test("kind and settings", () => {
    expect(spellcheckKind).toMatchObject({ size: { w: 8, h: 16, minW: 2, minH: 8 }, allowMultiple: false });
    expect(spellcheckSource.settings).toEqual(["dashboard.spellcheck"]);
  });

  test("empty server or text makes no request", async () => {
    const a = withServer("");
    expect(await check(a, { text: "hi", language: "en-US" })).toEqual({ language: "en-US", issues: [] });
    const b = withServer("https://lt.test/v2");
    expect(await check(b, { text: "  ", language: "bad lang" })).toEqual({ language: "auto", issues: [] });
    expect(a.requests.length + b.requests.length).toBe(0);
  });

  test("posts the form and parses the answer", async () => {
    const ctx = withServer("https://lt.test/v2/", () => Response.json(body));
    const r = await check(ctx, { text: source, language: "auto" }, "de-DE | Deutsch");
    expect(r.issues).toHaveLength(2);
    expect(ctx.requests[0]!.url).toBe("https://lt.test/v2/check");
    const form = ctx.requests[0]!.init!.body as URLSearchParams;
    expect(form.get("level")).toBe("picky");
    expect(form.get("preferredVariants")).toBe("en-US,de-DE");
    const ctx2 = withServer("https://lt.test/v2", () => Response.json(body));
    await check(ctx2, { text: source, language: "pt-BR" });
    expect((ctx2.requests[0]!.init!.body as URLSearchParams).has("preferredVariants")).toBe(false);
  });

  test("odd body and bad server", async () => {
    await expect(check(withServer("https://lt.test", () => Response.json({})), { text: "a" })).rejects.toMatchObject({ message: "The server answered in an unexpected format." });
    await expect(check(withServer("ftp://x"), { text: "a" })).rejects.toMatchObject({ message: "Enter a valid http(s) address." });
  });
});
