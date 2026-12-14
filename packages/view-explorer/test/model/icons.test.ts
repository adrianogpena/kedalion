import { describe, expect, test } from "bun:test";
import { fileIcon, folderIcon, isGenerated } from "../../src/model/icons";

describe("icons", () => {
  test("files by name, then extension", () => {
    expect(fileIcon("package.json")).toBe("i-file-node");
    expect(fileIcon("data.JSON")).toBe("i-file-json");
    expect(fileIcon("app.log.2")).toBe("i-file-log");
    expect(fileIcon(".env.local")).toBe("i-file-config");
    expect(fileIcon("Makefile")).toBe("i-file");
    expect(fileIcon("a.ts", "link")).toBe("i-link");
  });

  test("folders by name, else by the one kind of two or more files", () => {
    expect(folderIcon(".git")).toBe("i-folder-git");
    expect(folderIcon("node_modules")).toBe("i-folder-node");
    expect(folderIcon("x", ["a.sql", "b.sql"])).toBe("i-folder-database");
    expect(folderIcon("x", ["a.sql"])).toBe("i-folder");
    expect(folderIcon("x", ["a.sql", "b.md"])).toBe("i-folder");
  });

  test("generated folders", () => {
    expect(["node_modules", "dist", ".next", "coverage"].every(isGenerated)).toBe(true);
    expect(isGenerated("src")).toBe(false);
  });
});
