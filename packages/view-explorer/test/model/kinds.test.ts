import { describe, expect, test } from "bun:test";
import { effectiveName, type FileKind, hasToggle, kindOf, languageFor, previewFirst } from "../../src/model/kinds";

const KINDS: [FileKind, string][] = [
  ["log", "app.log server.log.1 server.log.2026-10-08 APP.LOG .env.log"],
  ["env", ".env .env.local prod.env"],
  ["table", "a.csv a.TSV"],
  ["notebook", "a.ipynb"],
  ["har", "a.har"],
  ["audio", "a.mp3 a.wav a.flac a.ogg a.m4a a.aac a.opus"],
  ["video", "a.mp4 a.m4v a.webm a.mov a.mkv a.avi"],
  ["font", "a.ttf a.otf a.woff a.woff2"],
  ["hex", "a.class a.exe a.dll a.so a.dylib a.bin a.msi a.o a.obj a.dat a.pyc"],
  ["sqlite", "a.sqlite a.sqlite3 a.db a.db3"],
  ["image", "a.png a.jpg a.jpeg a.gif a.webp a.ico"],
  ["svg", "a.svg"],
  ["pdf", "a.pdf"],
  ["archive", "a.zip a.7z a.rar a.tar a.gz a.tgz a.bz2 a.tbz2 a.xz a.txz a.lzma a.zst a.iso a.cab a.jar a.war a.whl a.nupkg a.apk a.docx a.xlsx a.pptx a.odt a.ods a.odp a.epub"],
  ["markdown", "a.md a.markdown a.mdx"],
  ["json", "a.json a.jsonc"],
  ["html", "a.html a.htm a.xhtml"],
  ["code", "a.ts a.sql a.xml .bashrc PKGBUILD Pipfile Cargo.lock .editorconfig .gitignore a.properties"],
  ["text", "a.txt README noext a.unknown"],
];

const LANGUAGES: [string, string][] = [
  ["shell", ".bashrc .zshrc PKGBUILD a.sh a.bash a.envrc"],
  ["toml", "Pipfile Cargo.lock a.toml"],
  ["properties", ".editorconfig .gitconfig .env .env.local prod.env a.properties a.ini a.cfg a.conf a.tfvars"],
  ["gitignore", ".gitignore .dockerignore .npmignore"],
  ["sql", "a.sql a.pls a.pkb a.pks a.pgsql a.mssql a.tsql"],
  ["json", "a.json a.jsonc"],
  ["xml", "a.xml a.xsd a.xsl a.xslt a.wsdl a.pom a.plist a.csproj a.fxml a.svg"],
  ["markdown", "a.md"],
  ["html", "a.html"],
  ["javascript", "a.js a.mjs a.cjs a.jsx"],
  ["typescript", "a.ts a.mts a.cts a.tsx"],
  ["css", "a.css"],
  ["python", "a.py"],
  ["yaml", "a.yaml a.yml"],
  ["rust", "a.rs"],
  ["go", "a.go"],
  ["c", "a.c"],
  ["cpp", "a.cpp"],
  ["csharp", "a.cs"],
  ["kotlin", "a.kt"],
  ["diff", "a.diff a.patch"],
  ["log", "a.log"],
];

describe("kinds", () => {
  test.each(KINDS)("kind %s", (kind, names) => {
    for (const name of names.split(" ")) expect([name, kindOf(name)]).toEqual([name, kind]);
  });

  test.each(LANGUAGES)("language %s", (language, names) => {
    for (const name of names.split(" ")) expect([name, languageFor(name)]).toEqual([name, language]);
  });

  test("uses the text only when the name says nothing", () => {
    expect(languageFor("run", [], "#!/usr/bin/env -S node --x\n")).toBe("javascript");
    expect(languageFor("run", [], "#!/usr/bin/python3.11\n")).toBe("python");
    expect(languageFor("run", [], "\n-*- mode: sql -*-\n")).toBe("sql");
    expect(languageFor("a.rs", [], "#!/bin/sh\n")).toBe("rust");
    expect(languageFor("run", [], "plain")).toBeUndefined();
  });

  test("associations come first, the first match wins", () => {
    const rules = [
      { pattern: "*.out", as: "log" },
      { pattern: "data?.TXT", as: "tsv" },
      { pattern: "*.txt", as: "md" },
    ];
    expect(kindOf("x/app.out", rules)).toBe("log");
    expect(kindOf("data1.txt", rules)).toBe("table");
    expect(kindOf("notes.txt", rules)).toBe("markdown");
    expect(languageFor("C:\\x\\notes.txt", rules)).toBe("markdown");
    expect(effectiveName("dir/data1.txt", rules)).toBe("file.tsv");
    expect(effectiveName("dir/a+b.csv", rules)).toBe("a+b.csv");
  });

  test("preview and toggle", () => {
    const kinds = KINDS.map(([kind]) => kind);
    expect(kinds.filter(previewFirst)).toEqual(["table", "notebook", "har", "svg"]);
    expect(kinds.filter(hasToggle)).toEqual(["env", "table", "notebook", "har", "svg", "json", "html"]);
  });
});
