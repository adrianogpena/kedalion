import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkLocalFile, clampInt, normaliseAddress } from "../../src/ext/g8";

const web = (s: string) => normaliseAddress(s, { allowFile: true });
const strict = (s: string) => normaliseAddress(s, { allowFile: false });
const fails = (fn: () => unknown, code: string, message: string) => {
  try {
    fn();
  } catch (e: any) {
    expect(e.code).toBe(code);
    expect(e.message).toBe(message);
    return;
  }
  throw new Error("did not throw");
};

describe("normaliseAddress", () => {
  test("host-like text gets a scheme", () => {
    expect(web("localhost")).toBe("http://localhost");
    expect(web(" localhost:3000/app ")).toBe("http://localhost:3000/app");
    expect(web("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(web("[::1]:9000/x")).toBe("http://[::1]:9000/x");
    expect(web("example.com")).toBe("https://example.com");
    expect(web("docs.example.com:8443/a?b=1#c")).toBe("https://docs.example.com:8443/a?b=1#c");
  });

  test("full addresses pass", () => {
    expect(web("https://example.com/a")).toBe("https://example.com/a");
    expect(web("http://localhost:1/")).toBe("http://localhost:1/");
    expect(web("about:blank")).toBe("about:blank");
  });

  test("free text and other schemes", () => {
    fails(() => web("hello world"), "invalid_url", '"hello world" is not an address; pass an http(s) URL or a host name');
    fails(() => web("singleword"), "invalid_url", '"singleword" is not an address; pass an http(s) URL or a host name');
    fails(() => web(""), "invalid_url", '"" is not an address; pass an http(s) URL or a host name');
    fails(() => web("data:text/html,x"), "invalid_url", "only http, https, file and about:blank addresses are allowed");
    fails(() => web("javascript:alert(1)"), "invalid_url", "only http, https, file and about:blank addresses are allowed");
    fails(() => web("view-source:https://a.test"), "invalid_url", "only http, https, file and about:blank addresses are allowed");
    fails(() => web("ftp://a.test"), "invalid_url", "only http, https, file and about:blank addresses are allowed");
    fails(() => web("about:config"), "invalid_url", "only http, https, file and about:blank addresses are allowed");
    fails(() => web("http://"), "invalid_url", "Invalid address: http://");
  });

  test("file addresses", () => {
    expect(web("C:\\dir\\a b.html")).toBe("file:///C:/dir/a%20b.html");
    expect(web("C:/dir/a.html")).toBe("file:///C:/dir/a.html");
    expect(web("file:///C:/dir/a.html")).toBe("file:///C:/dir/a.html");
    fails(() => web("file://server/share/a.html"), "invalid_url", "Only local file addresses are allowed");
    fails(() => web("file://localhost/C:/a.html"), "invalid_url", "Only local file addresses are allowed");
    fails(() => web("\\\\server\\share\\a.html"), "invalid_url", "Only local file addresses are allowed");
  });

  test("file addresses are refused where only web is allowed", () => {
    fails(() => strict("file:///C:/a.html"), "invalid_url", "only http(s) addresses are allowed");
    fails(() => strict("C:\\a.html"), "invalid_url", "only http(s) addresses are allowed");
    fails(() => strict("javascript:1"), "invalid_url", "only http(s) addresses are allowed");
    expect(strict("example.com")).toBe("https://example.com");
  });
});

describe("checkLocalFile", () => {
  const dir = mkdtempSync(join(tmpdir(), "kd-g8-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const urlOf = (p: string) => normaliseAddress(p, { allowFile: true });
  mkdirSync(join(dir, "folder"));
  writeFileSync(join(dir, "a.html"), "<p>x</p>");
  writeFileSync(join(dir, "b.exe"), "x");
  writeFileSync(join(dir, "c.JSON"), "{}");

  test("accepts an existing file with a listed extension", async () => {
    await checkLocalFile(urlOf(join(dir, "a.html")));
    await checkLocalFile(urlOf(join(dir, "c.JSON")));
  });

  test("refuses a folder, a missing file, other extensions and hosts", async () => {
    await expect(checkLocalFile(urlOf(join(dir, "folder")))).rejects.toMatchObject({ code: "invalid_url" });
    await expect(checkLocalFile(urlOf(join(dir, "nope.html")))).rejects.toMatchObject({ code: "not_found" });
    await expect(checkLocalFile(urlOf(join(dir, "b.exe")))).rejects.toMatchObject({
      code: "invalid_url",
      message: "file: addresses open only html, htm, xhtml, svg, txt, json, xml and image files",
    });
    await expect(checkLocalFile("file://server/share/a.html")).rejects.toMatchObject({ message: "Only local file addresses are allowed" });
  });
});

describe("clampInt", () => {
  test("truncates, clamps and falls back", () => {
    expect(clampInt(5.9, 1, 10, 3)).toBe(5);
    expect(clampInt(-4, 1, 10, 3)).toBe(1);
    expect(clampInt(99, 1, 10, 3)).toBe(10);
    expect(clampInt(Number.NaN, 1, 10, 3)).toBe(3);
    expect(clampInt(Number.POSITIVE_INFINITY, 1, 10, 3)).toBe(3);
    expect(clampInt("7", 1, 10, 3)).toBe(3);
    expect(clampInt(undefined, 1, 10, 3)).toBe(3);
  });
});
