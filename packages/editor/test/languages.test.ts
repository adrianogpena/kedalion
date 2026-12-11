import { describe, expect, test } from "bun:test";
import { highlightLines, LANGUAGE_IDS, languageOfContent, languageOfFile, loadLanguage, resolveLanguage } from "../src";

describe("language detection", () => {
  test("by file name and extension", () => {
    expect(languageOfFile("src/main.rs")).toBe("rust");
    expect(languageOfFile("C:\\x\\App.TSX")).toBe("typescript");
    expect(languageOfFile(".gitignore")).toBe("gitignore");
    expect(languageOfFile(".env.local")).toBe("properties");
    expect(languageOfFile("notes.unknown")).toBeUndefined();
  });

  test("by shebang and modeline", () => {
    expect(languageOfContent("run", "#!/usr/bin/env -S node --x\n")).toBe("javascript");
    expect(languageOfContent("run", "#!/bin/bash\n")).toBe("shell");
    expect(languageOfContent("x", "# -*- mode: python -*-\n")).toBe("python");
    expect(languageOfContent("x", "plain")).toBeUndefined();
  });

  test("aliases", () => {
    expect(resolveLanguage("ts")).toBe("typescript");
    expect(resolveLanguage("C++")).toBe("cpp");
    expect(resolveLanguage("yml")).toBe("yaml");
    expect(resolveLanguage("nope")).toBeUndefined();
  });

  test("every language loads", async () => {
    for (const id of LANGUAGE_IDS) expect((await loadLanguage(id)).language).toBeDefined();
  });
});

describe("highlighting", () => {
  const classesOf = (lines: Awaited<ReturnType<typeof highlightLines>>) => lines?.flat().map((t) => t.classes).join(" ") ?? "";

  test("unknown language gives null", async () => {
    expect(await highlightLines("x", "nope")).toBeNull();
  });

  test("keyword and string get classes", async () => {
    const lines = await highlightLines('const a = "x";\n', "ts");
    expect(lines?.length).toBe(2);
    expect(classesOf(lines)).toContain("ed-keyword");
    expect(classesOf(lines)).toContain("ed-string");
  });

  test("markdown frontmatter is yaml and a fence takes its alias", async () => {
    const md = "---\ntitle: 1\n---\n\n```js\nconst a = 1;\n```\n";
    const lines = await highlightLines(md, "md");
    const tokens = lines?.flat() ?? [];
    expect(tokens.find((t) => t.text === "title")?.classes).toContain("ed-atom");
    expect(tokens.find((t) => t.text === "const")?.classes).toContain("ed-keyword");
  });

  test("html style is css and script is javascript", async () => {
    const html = "<style>a { color: red }</style><script>const x = 1;</script>";
    const tokens = (await highlightLines(html, "html"))?.flat() ?? [];
    expect(tokens.find((t) => t.text === "color")?.classes).toContain("ed-property");
    expect(tokens.find((t) => t.text === "const")?.classes).toContain("ed-keyword");
  });
});
