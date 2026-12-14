import { describe, expect, test } from "bun:test";
import { FileNesting, NESTING_DEFAULTS } from "../../src/model/nesting";

const nested = (patterns: Record<string, string>, files: string[], folder = "src") => {
  const out: Record<string, string[]> = {};
  for (const [parent, children] of new FileNesting(patterns).nest(files, folder)) if (children.size) out[parent] = [...children].sort();
  return out;
};

describe("FileNesting", () => {
  test("default patterns", () => {
    expect(nested(NESTING_DEFAULTS, ["package.json", "bun.lock", "yarn.lock", "readme.md", "a.js", "a.js.map", "a.d.ts"])).toEqual({
      "package.json": ["bun.lock", "yarn.lock"],
      "a.js": ["a.d.ts", "a.js.map"],
    });
  });

  test("${capture}, ${basename}, ${extname} and ${dirname}", () => {
    expect(nested({ "*.ts": "${capture}.spec.ts" }, ["Foo.ts", "Foo.spec.ts", "Bar.spec.ts"])).toEqual({ "Foo.ts": ["Foo.spec.ts"] });
    expect(nested({ "*.json": "${basename}.${extname}.bak, ${dirname}.lock" }, ["a.json", "a.json.bak", "src.lock"])).toEqual({
      "a.json": ["a.json.bak", "src.lock"],
    });
  });

  test("${basename} is empty for a name without an inner dot", () => {
    expect(nested({ ".env": "${basename}.local" }, [".env", ".local"])).toEqual({ ".env": [".local"] });
  });

  test("a child pattern may have its own star", () => {
    expect(nested({ "tsconfig.json": "tsconfig.*.json" }, ["tsconfig.json", "tsconfig.app.json", "other.json"])).toEqual({
      "tsconfig.json": ["tsconfig.app.json"],
    });
  });

  test("chains nest under the root ancestor, several parents show the file under each", () => {
    expect(nested({ "*.ts": "${capture}.js", "*.js": "${capture}.js.map" }, ["a.ts", "a.js", "a.js.map"])).toEqual({ "a.ts": ["a.js", "a.js.map"] });
    expect(nested({ "x.a": "z", "y.b": "z" }, ["x.a", "y.b", "z"])).toEqual({ "x.a": ["z"], "y.b": ["z"] });
  });

  test("cycles and self parents stay top level", () => {
    const top = new FileNesting({ "a.txt": "b.txt", "b.txt": "a.txt" }).nest(["a.txt", "b.txt"], "x");
    expect([...top.keys()]).toEqual(["a.txt", "b.txt"]);
    expect(nested({ "*.txt": "*.txt" }, ["a.txt"])).toEqual({});
  });

  test("a malformed parent pattern is skipped", () => {
    expect(nested({ "*a*": "x", "a.txt": "b.txt" }, ["a.txt", "b.txt", "x"])).toEqual({ "a.txt": ["b.txt"] });
  });
});
