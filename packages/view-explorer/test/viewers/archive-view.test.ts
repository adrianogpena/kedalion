import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext } from "../../src/viewers/frame";

useDom();

let archive: typeof import("../../src/viewers/archive-view");
beforeAll(async () => {
  archive = await import("../../src/viewers/archive-view");
});

afterEach(() => document.body.replaceChildren());

const entry = (path: string, size: number, mtime = 0, dir = false, encrypted = false) => ({ path, dir, size, mtime, encrypted });
const ENTRIES = [entry("docs", 0, 0, true), entry("docs/a.txt", 5, 2000), entry("docs/b.txt", 9, 1000, false, true)];

async function setup(truncated = false) {
  const host = document.createElement("div");
  document.body.append(host);
  const state = { deps: { call: async () => ({ entries: ENTRIES, truncated }) } };
  const ctx = { host, state, ref: { project: "p", path: "x.zip" }, signal: new AbortController().signal, status: () => {} };
  await archive.archiveViewer(ctx as unknown as ViewerContext);
  const names = () => [...host.querySelectorAll("li b")].map((b) => b.textContent);
  const header = (key: string) => host.querySelector<HTMLElement>(`button[data-key=${key}]`)!;
  return { host, names, header };
}

describe("archive viewer", () => {
  test("cycles a size header through descending, ascending and archive order", async () => {
    const { names, header } = await setup();
    expect(names()).toEqual(["docs/", "a.txt", "b.txt"]);
    header("size").click();
    expect(names()).toEqual(["b.txt", "a.txt", "docs/"]);
    expect(header("size").getAttribute("aria-sort")).toBe("descending");
    header("size").click();
    expect(header("size").getAttribute("aria-sort")).toBe("ascending");
    header("size").click();
    expect(names()).toEqual(["docs/", "a.txt", "b.txt"]);
    expect(header("name").getAttribute("aria-sort")).toBe("ascending");
  });

  test("indents in archive order, flattens when sorted and marks encrypted entries", async () => {
    const { host, header } = await setup(true);
    const name = () => host.querySelectorAll<HTMLElement>(".nc-fv-arch-name")[1]!;
    expect(name().style.getPropertyValue("--d")).toBe("1");
    expect(host.querySelectorAll(".nc-fv-arch-lock svg")).toHaveLength(1);
    expect(host.querySelector(".ex-banners")!.textContent).toContain("20,000");
    header("mtime").click();
    expect(host.querySelector("li em")!.textContent).toBe("docs/");
  });

  test("filters after a short wait", async () => {
    const { host, names } = await setup();
    const input = host.querySelector("input")!;
    input.value = "B.T";
    input.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 200));
    expect(names()).toEqual(["b.txt"]);
    expect(host.querySelector(".ex-table-sum")!.textContent).toStartWith("1 of 3 entries");
  });
});
