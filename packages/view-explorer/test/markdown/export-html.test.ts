import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { FileRef } from "../../src/types";

useDom();

const { buildExportHtml, exportMarkdownHtml, MAX_EMBED_BYTES } = await import("../../src/markdown/export-html");

const FILE: FileRef = { project: "p", path: "docs/notes.md" };
const png = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

const raw = async (ref: FileRef) => {
  if (ref.path === "docs/a.png") return png();
  if (ref.path === "docs/big.png") return new Blob([new Uint8Array(MAX_EMBED_BYTES + 1)], { type: "image/png" });
  if (ref.path === "docs/note.txt") return new Blob(["x"], { type: "text/plain" });
  throw new Error("missing");
};

const TEXT = [
  "---",
  "title: Notes",
  "---",
  "# One two",
  "[down](#one-two)",
  "![small](a.png) ![huge](big.png) ![text](note.txt) ![gone](no.png) ![far](https://example.com/x.png)",
  '<script>alert(1)</script><a href="https://example.com" onclick="alert(1)">out</a>',
  "",
  "```mermaid",
  "graph LR",
  "```",
].join("\n");

describe("export HTML", () => {
  test("follows the content rules", async () => {
    const page = await buildExportHtml(TEXT, FILE, raw);
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain("<title>notes.md</title>");
    expect(page).toContain("<style>");
    expect(page).toContain('class="md-frontmatter"');
    expect(page).toContain('id="one-two"');
    expect(page).toContain('src="data:image/png;base64,AQID"');
    for (const alt of ["huge", "text", "gone"]) {
      expect(page).toContain(alt);
      expect(page).not.toContain(`alt="${alt}"`);
    }
    expect(page).toContain("md-img-blocked");
    expect(page).not.toContain("<script");
    expect(page).not.toContain("onclick");
    expect(page).not.toContain('src="data:,');
    expect(page).toContain("graph LR");
  });

  function fakes(target: string | undefined) {
    const picks: unknown[] = [];
    const calls: unknown[] = [];
    const stale: string[] = [];
    const state = {
      deps: {
        ask: { file: async (opts: unknown) => (picks.push(opts), target) },
        call: async (_name: string, input: { target: string }) => (calls.push(input), { path: input.target, etag: "1" }),
        notify: { notice: () => {}, errorBar: () => {} },
      },
      projects: { get: () => ({ path: "/repo" }), locate: () => FILE },
      names: { invalidate: (project: string) => stale.push(project) },
    } as unknown as Parameters<typeof exportMarkdownHtml>[0];
    return { state, picks, calls, stale };
  }

  test("saves to the picked target, starting in the file's folder", async () => {
    const { state, picks, calls, stale } = fakes("/repo/docs/notes.html");
    expect(await exportMarkdownHtml(state, FILE, "# A", raw)).toBe(true);
    expect(picks[0]).toMatchObject({ mode: "save", purpose: "file-export", name: "notes.html", start: "/repo/docs" });
    expect(calls[0]).toMatchObject({ target: "/repo/docs/notes.html", encoding: "utf8" });
    expect(stale).toEqual(["p"]);
  });

  test("writes nothing when the dialog is cancelled", async () => {
    const { state, calls } = fakes(undefined);
    expect(await exportMarkdownHtml(state, FILE, "# A", raw)).toBe(false);
    expect(calls).toEqual([]);
  });
});
