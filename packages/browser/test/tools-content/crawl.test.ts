import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultPattern, matchesPattern, pageKey } from "../../src/ext/g11";
import { setBrowserService } from "../../src/holder";
import { bodyOf, deps, evalValue, fakeService, fakeSession, PNG, rec, resourceReplies, runTool, tmp, type Resources } from "./helpers";

afterEach(() => setBrowserService(undefined));

interface Page {
  title?: string;
  markdown?: string;
  links?: string[];
  status?: number;
  challenge?: string | null;
  navError?: string;
}

function site(pages: Record<string, Page>, resources: Resources = {}, tabs = [] as ReturnType<typeof rec>[]) {
  let current = "about:blank";
  const net: any[] = [{ id: 1, method: "GET", url: "x", type: "document", status: 200, done: true }];
  const state = { streams: new Map<string, Buffer>() };
  const replies = resourceReplies(resources, state);
  const visited: string[] = [];
  const session = fakeSession((method, p) => {
    const r = replies(method, p);
    if (r !== undefined) return r;
    if (method !== "Runtime.evaluate") return {};
    const e = String(p.expression);
    if (e === "document.readyState") return { result: { value: "complete" } };
    const page = pages[current];
    const b = bodyOf(e);
    if (b.includes("title: document.title")) return evalValue({ title: page?.title ?? "", url: current, challenge: page?.challenge ?? null });
    if (b.includes("kd.markdown(")) return evalValue({ title: page?.title ?? "Untitled", url: current, markdown: page?.markdown ?? `body of ${current}` });
    if (b.includes("kd.images(")) {
      const imgs = [...(page?.markdown ?? "").matchAll(/\]\((https:[^)]+\.png)\)/g)].map((m) => ({ src: m[1] }));
      return evalValue({ images: imgs, sprites: [] });
    }
    if (b.includes("a[href]")) return evalValue(page?.links ?? []);
    return evalValue(null);
  });
  const f = fakeService({ tabs, session, network: net, downloads: tmp() });
  f.svc.navigate = async (_id: string, url: string) => {
    visited.push(url);
    current = url;
    const pg = pages[url];
    net.length = 0;
    net.push({ id: visited.length + 1, method: "GET", url, type: "document", status: pg?.status ?? 200, done: true });
    return pg?.navError;
  };
  return { f, visited };
}

const guide: Record<string, Page> = {
  "https://s.test/guide/": {
    title: "Guide - S",
    links: ["https://s.test/guide/a", "https://s.test/guide/b#x", "https://s.test/other/c", "https://s.test/guide/logo.png", "https://s.test/guide/a", "mailto:x@y.z"],
  },
  "https://s.test/guide/a": { title: "A page", links: ["https://s.test/guide/"] },
  "https://s.test/guide/b": { title: "B page", links: ["https://s.test/guide/deep"] },
  "https://s.test/guide/deep": { title: "Deep" },
};

const crawl = (args: Record<string, unknown>, d = deps()) => runTool("browser_crawl", { delayMs: 250, ...args }, d) as Promise<string>;

describe("crawl helpers", () => {
  test("pattern matching: prefix, path, wildcard, case", () => {
    expect(defaultPattern("https://s.test/guide/intro")).toBe("https://s.test/guide/");
    expect(matchesPattern("https://s.test/guide/a", "https://s.test/guide/")).toBe(true);
    expect(matchesPattern("https://s.test/other/a", "https://s.test/guide/")).toBe(false);
    expect(matchesPattern("https://s.test/wiki/x?y=1", "/wiki/*")).toBe(true);
    expect(matchesPattern("https://s.test/Wiki/X", "/wiki/*")).toBe(true);
    expect(matchesPattern("https://s.test/a/b/c", "https://s.test/*/c")).toBe(true);
    expect(matchesPattern("https://s.test/a.b", "/a.b")).toBe(true);
    expect(matchesPattern("not a url", "/a")).toBe(false);
    expect(pageKey("https://s.test/a#top")).toBe("https://s.test/a");
  });
});

describe("browser_crawl", () => {
  test("follows the pattern breadth-first, writes numbered pages and index.md, closes its tab", { timeout: 20_000 }, async () => {
    const { f, visited } = site(guide);
    const dir = join(tmp(), "out");
    const r = await crawl({ url: "https://s.test/guide/", depth: 1, dir });
    expect(visited).toEqual(["https://s.test/guide/", "https://s.test/guide/a", "https://s.test/guide/b"]);
    expect(readdirSync(dir).sort()).toEqual(["001-guide.md", "002-a-page.md", "003-b-page.md", "index.md"]);
    expect(readFileSync(join(dir, "002-a-page.md"), "utf8")).toBe("# A page\n\nSource: https://s.test/guide/a\n\nbody of https://s.test/guide/a\n");
    const index = readFileSync(join(dir, "index.md"), "utf8");
    expect(index).toContain("# Crawl of https://s.test/guide/\n\nPattern: https://s.test/guide/\n");
    expect(index).toContain("- [A page](002-a-page.md) — https://s.test/guide/a");
    expect(r).toContain(`3 pages saved in ${dir} (index.md). Pattern: https://s.test/guide/`);
    expect(r).toContain("Verified on disk: 3 of 3 files");
    expect(r).toContain("Links skipped: outsidePattern 1, notAPage 1, alreadySeen 2, depthLimit 1");
    expect(f.opened[0]).toEqual({ caller: "L1", url: "about:blank", newTab: true });
    expect(f.pins.map((p) => p.on)).toEqual([true, false]);
    expect(f.closed).toEqual(["t1"]);
  });

  test("maxPages stops and reports the links left", { timeout: 20_000 }, async () => {
    const { visited } = site(guide);
    const r = await crawl({ url: "https://s.test/guide/", maxPages: 2, dir: join(tmp(), "o") });
    expect(visited.length).toBe(2);
    expect(r).toContain("2 pages saved");
    expect(r).toContain("1 matching links not visited (raise maxPages or depth)");
  });

  test("failures are recorded with their reason in the summary and index.md", { timeout: 20_000 }, async () => {
    const pages: Record<string, Page> = {
      "https://s.test/g/": { title: "Start", links: ["https://s.test/g/a", "https://s.test/g/b", "https://s.test/g/c", "https://s.test/g/d"] },
      "https://s.test/g/a": { status: 404 },
      "https://s.test/g/b": { status: 429 },
      "https://s.test/g/c": { navError: "net::ERR_NAME_NOT_RESOLVED" },
      "https://s.test/g/d": { status: 503 },
    };
    site(pages);
    const dir = join(tmp(), "o");
    const r = await crawl({ url: "https://s.test/g/", dir });
    expect(r).toContain("1 pages saved");
    expect(r).toContain("Failed (4):");
    expect(r).toContain("https://s.test/g/a: HTTP 404 not found");
    expect(r).toContain("https://s.test/g/b: HTTP 429 rate limited: raise delayMs");
    expect(r).toContain("https://s.test/g/c: host not found (net::ERR_NAME_NOT_RESOLVED)");
    expect(r).toContain("https://s.test/g/d: HTTP 503 server error");
    expect(readFileSync(join(dir, "index.md"), "utf8")).toContain("## Failed\n\n- https://s.test/g/a: HTTP 404 not found");
  });

  test("a bot check stops the crawl and leaves the tab pinned", { timeout: 20_000 }, async () => {
    const pages: Record<string, Page> = {
      "https://s.test/g/": { title: "Start", links: ["https://s.test/g/a"] },
      "https://s.test/g/a": { title: "Wall", challenge: "Cloudflare" },
    };
    const { f } = site(pages);
    const r = await crawl({ url: "https://s.test/g/", dir: join(tmp(), "o") });
    expect(r).toContain("Stopped at a bot check on https://s.test/g/a: ask the user to complete it in the Browser view (tab t1)");
    expect(r).toContain("1 pages saved");
    expect(f.closed).toEqual([]);
    expect(f.pins.map((p) => p.on)).toEqual([true]);
    expect(f.notified).toEqual([{ tab: "t1", reason: "bot" }]);
  });

  test("the maxMb budget stops after the page that exceeded it", { timeout: 20_000 }, async () => {
    const pages: Record<string, Page> = {
      "https://s.test/g/": { title: "Big", markdown: "x".repeat(1_100_000), links: ["https://s.test/g/a"] },
      "https://s.test/g/a": { title: "Next" },
    };
    const { visited } = site(pages);
    const r = await crawl({ url: "https://s.test/g/", maxMb: 1, dir: join(tmp(), "o") });
    expect(visited).toEqual(["https://s.test/g/"]);
    expect(r).toContain("Stopped: the maxMb budget was reached; saved pages are kept.");
  });

  test("the maxSeconds budget is measured with the clock of the deps", { timeout: 20_000 }, async () => {
    const { visited } = site(guide);
    let t = 0;
    const r = await crawl({ url: "https://s.test/guide/", maxSeconds: 10, dir: join(tmp(), "o") }, deps({ now: () => (t += 6000) }));
    expect(visited.length).toBe(1);
    expect(r).toContain("Stopped: the maxSeconds budget ran out; saved pages are kept.");
  });

  test("images=true saves into images/ and rewrites the links", { timeout: 20_000 }, async () => {
    const pages: Record<string, Page> = { "https://s.test/g/": { title: "Pics", markdown: "see ![a](https://s.test/img/a.png) and [x](https://s.test/g/other)" } };
    site(pages, { "https://s.test/img/a.png": { bytes: PNG, type: "image/png" } });
    const dir = join(tmp(), "o");
    const r = await crawl({ url: "https://s.test/g/", images: true, dir });
    expect(r).toContain("1 pages saved in");
    expect(r).toContain(", 1 images in images/");
    expect(r).toContain("Verified on disk: 2 of 2 files");
    expect(existsSync(join(dir, "images", "a.png"))).toBe(true);
    expect(readFileSync(join(dir, "001-pics.md"), "utf8")).toContain("![a](images/a.png) and [x](https://s.test/g/other)");
  });

  test("the start page comes from the tab; without a usable start it is invalid_url", { timeout: 20_000 }, async () => {
    const { visited } = site(guide, {}, [rec({ id: "t0", url: "https://s.test/guide/a" })]);
    await crawl({ maxPages: 1, dir: join(tmp(), "o") });
    expect(visited).toEqual(["https://s.test/guide/a"]);
    const msg = "Pass url (http or https), or open the start page first.";
    site(guide, {}, [rec({ id: "t0", url: "about:blank" })]);
    await expect(crawl({})).rejects.toMatchObject({ code: "invalid_url", message: msg });
    site(guide);
    await expect(crawl({})).rejects.toMatchObject({ code: "invalid_url", message: msg });
    await expect(crawl({ url: "file:///C:/a.html" })).rejects.toMatchObject({ code: "invalid_url" });
    await expect(crawl({ url: "https://s.test/", dir: "rel" })).rejects.toMatchObject({ code: "invalid_args" });
  });

  test("the default folder is <downloads>/kedalion/<host>/crawl-<time>", { timeout: 20_000 }, async () => {
    const { f } = site(guide);
    const r = await crawl({ url: "https://www.s.test/guide/", maxPages: 1 });
    expect(r).toContain(join(f.svc.downloadsDir(), "kedalion", "s.test", "crawl-19700112-134640"));
  });
});
