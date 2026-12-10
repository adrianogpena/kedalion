import { afterEach, describe, expect, test } from "bun:test";
import { createStateTools } from "../../src/ext/g13";
import { setBrowserService } from "../../src/holder";
import { ctx, deps, fakeService, fakeSession, textOf } from "./fakes";

afterEach(() => setBrowserService(undefined));

const tools = () => createStateTools(deps);
const run = async (name: string, args: object = {}) => tools().find((t) => t.name === name)!.handler(ctx, args);
const fail = async (name: string, args: object) => {
  try {
    await run(name, args);
  } catch (e) {
    return e as { code: string; message: string };
  }
  throw new Error("expected an error");
};

const cookie = (name: string, extra: object = {}) => ({ name, value: `v-${name}`, domain: ".example.com", path: "/", size: 5, httpOnly: false, secure: false, ...extra });

describe("cookies", () => {
  const install = (cookies: object[], opts: { all?: object[]; warning?: string } = {}) => {
    const { session, calls } = fakeSession({ "Network.getCookies": () => ({ cookies }) });
    const clientCalls: string[] = [];
    const client = {
      async send(method: string) {
        clientCalls.push(method);
        return method === "Storage.getCookies" ? { cookies: opts.all ?? cookies } : {};
      },
    };
    setBrowserService(fakeService({ session, client, warning: opts.warning }).svc);
    return { calls, clientCalls };
  };

  test("lines and empty", async () => {
    install([cookie("a", { expires: 1800000000, httpOnly: true, secure: true, sameSite: "Lax" }), cookie("b")]);
    const out = textOf(await run("browser_cookies"));
    expect(out).toBe(".example.com/  a=v-a  expires 2027-01-15T08:00:00.000Z HttpOnly Secure SameSite=Lax\n.example.com/  b=v-b  session");
    expect(textOf(await run("browser_cookies", { name: "B" }))).toBe(".example.com/  b=v-b  session");
    expect(await run("browser_cookies", { name: "zzz" })).toBe("No cookies.");
  });

  test("scope all uses the browser client", async () => {
    const { clientCalls } = install([cookie("a")], { all: [cookie("x"), cookie("y")] });
    expect(textOf(await run("browser_cookies", { scope: "all" })).split("\n")).toHaveLength(2);
    expect(clientCalls).toEqual(["Storage.getCookies"]);
  });

  test("set sends the cookie and returns the text", async () => {
    const { calls } = install([]);
    expect(await run("browser_cookie_set", { name: "n", value: "v", secure: true, expires: 1900000000, sameSite: "None" })).toBe("Cookie n set.");
    expect(calls.find((c) => c.method === "Network.setCookie")!.params).toEqual({
      name: "n",
      value: "v",
      path: "/",
      url: "https://app.example.com/home",
      expires: 1900000000,
      secure: true,
      sameSite: "None",
    });
  });

  test("a rejected cookie is invalid_args", async () => {
    const { session } = fakeSession({ "Network.setCookie": () => ({ success: false }) });
    setBrowserService(fakeService({ session }).svc);
    expect((await fail("browser_cookie_set", { name: "n", value: "v" })).code).toBe("invalid_args");
  });

  test("clear counts, deletes by name and warns", async () => {
    const { calls, clientCalls } = install([cookie("a"), cookie("b"), cookie("a", { domain: "other.com" })], { warning: "Warning: w" });
    expect(await run("browser_cookies_clear", { name: "a", domain: ".example.com" })).toBe("Deleted 1 cookie named a.\nWarning: w");
    expect(calls.filter((c) => c.method === "Network.deleteCookies")).toHaveLength(1);
    expect(textOf(await run("browser_cookies_clear", { name: "a" }))).toStartWith("Deleted 2 cookies named a.");
    expect(textOf(await run("browser_cookies_clear"))).toStartWith("Cleared 3 cookies.");
    expect(textOf(await run("browser_cookies_clear", { scope: "all" }))).toStartWith("Cleared 3 cookies.");
    expect(clientCalls).toEqual(["Storage.getCookies", "Storage.clearCookies"]);
  });
});

describe("storage", () => {
  const items = (rows: string[][]) => ({ entries: rows });
  const install = (url = "https://app.example.com/home") => {
    const { session, calls } = fakeSession({
      "DOMStorage.getDOMStorageItems": (p) => (p.storageId.isLocalStorage ? items([["k1", "v1"], ["long", "x".repeat(250)]]) : items([])),
      "IndexedDB.requestDatabaseNames": () => ({ databaseNames: ["db1"] }),
    });
    setBrowserService(fakeService({ session, rec: { id: "t1", url } as any }).svc);
    return calls;
  };

  test("text of the three storages, one kind and no web storage", async () => {
    install();
    const out = textOf(await run("browser_storage"));
    expect(out).toContain("Origin: https://app.example.com\nlocalStorage (2):\n  k1 = v1\n  long = " + "x".repeat(200) + "... (250 chars)");
    expect(out).toContain("sessionStorage (0):\nIndexedDB (1):\n  db1");
    expect(textOf(await run("browser_storage", { kind: "indexeddb" }))).toBe("Origin: https://app.example.com\nIndexedDB (1):\n  db1");
    install("about:blank");
    expect(textOf(await run("browser_storage"))).toBe("This page has no web storage.");
    expect((await fail("browser_storage_set", { kind: "local", key: "a", value: "b" })).message).toBe("This page has no web storage.");
  });

  test("set, remove and clear texts", async () => {
    const calls = install();
    expect(await run("browser_storage_set", { kind: "local", key: "a", value: "b" })).toBe("localStorage a set.");
    expect(calls.at(-1)).toMatchObject({ method: "DOMStorage.setDOMStorageItem", params: { key: "a", value: "b" } });
    expect(await run("browser_storage_clear", { kind: "session", key: "a" })).toBe("Removed a from session.");
    expect(await run("browser_storage_clear", { kind: "local" })).toBe("Cleared local.");
    expect(calls.at(-1)!.method).toBe("DOMStorage.clear");
    expect(await run("browser_storage_clear", { kind: "site", includeCache: true })).toBe("Site data cleared.");
    expect(calls.slice(-2).map((c) => c.method)).toEqual(["Storage.clearDataForOrigin", "Network.clearBrowserCache"]);
    await run("browser_storage_clear", { kind: "indexeddb" });
    expect(calls.at(-1)).toMatchObject({ method: "IndexedDB.deleteDatabase", params: { databaseName: "db1" } });
  });
});

describe("browser_emulate", () => {
  const install = () => {
    const fs = fakeService();
    setBrowserService(fs.svc);
    return fs;
  };

  test("preset first, explicit fields override", async () => {
    const fs = install();
    const out = textOf(await run("browser_emulate", { preset: "iphone-14", dpr: 2, locale: "pt-BR", network: "slow3g" }));
    expect(out.startsWith("Emulation: ")).toBe(true);
    expect(fs.emulation.value).toMatchObject({ preset: "iphone-14", width: 390, height: 844, dpr: 2, mobile: true, locale: "pt-BR", network: "slow3g" });
    expect((fs.emulation.value as { userAgent: string }).userAgent).toContain("iPhone");
    expect(out).toBe(`Emulation: ${JSON.stringify(fs.emulation.value)}`);
  });

  test("laptop preset and custom size clamp", async () => {
    const fs = install();
    await run("browser_emulate", { preset: "laptop" });
    expect(fs.emulation.value).toEqual({ preset: "laptop", width: 1280, height: 800, dpr: 1, mobile: false });
    await run("browser_emulate", { width: 99999, height: 0, dpr: 50, cacheDisabled: true });
    expect(fs.emulation.value).toEqual({ width: 10000, height: 1, dpr: 10, cacheDisabled: true });
  });

  test("reset and errors", async () => {
    const fs = install();
    await run("browser_emulate", { preset: "pixel-7" });
    expect(await run("browser_emulate", { reset: true })).toBe("Emulation cleared.");
    expect(fs.emulation.value).toBeNull();
    expect((await fail("browser_emulate", { preset: "nokia" })).code).toBe("invalid_args");
    expect((await fail("browser_emulate", { width: 100 })).message).toBe("Pass width and height together.");
  });
});

describe("tool metadata", () => {
  test("names and readOnlyHint", () => {
    expect(Object.fromEntries(tools().map((t) => [t.name, t.annotations.readOnlyHint]))).toEqual({
      browser_cookies: true,
      browser_cookie_set: false,
      browser_cookies_clear: false,
      browser_storage: true,
      browser_storage_set: false,
      browser_storage_clear: false,
      browser_emulate: false,
    });
  });
});
