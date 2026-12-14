import { describe, expect, test } from "bun:test";
import { markRange, parseTerms } from "../../src/search/query";

describe("search terms", () => {
  test("splits words, phrases and alternatives and leaves filters out", () => {
    expect(parseTerms('foo "a b" type:file|dir larger:10mb newer:7d | bar|baz')).toEqual({ any: [["foo", "a b"], ["bar"], ["baz"]], exact: false });
    expect(parseTerms("case:exact Foo type:nope")).toEqual({ any: [["Foo", "type:nope"]], exact: true });
  });

  test("marks the first term of the alternative that matches", () => {
    expect(markRange(parseTerms("zz | Beta alpha"), "ALPHA beta")).toEqual([6, 10]);
    expect(markRange(parseTerms("missing beta"), "a beta")).toEqual([2, 6]);
    expect(markRange(parseTerms("case:exact beta"), "Beta")).toBeNull();
    expect(markRange(parseTerms("type:file"), "file")).toBeNull();
  });
});
