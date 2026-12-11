import { describe, expect, test } from "bun:test";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { dashboardMigrations } from "../../src/base/migration";
import { authHeader, connectionRoutes, createConnectionStore, ghHostname } from "../../src/ext/g4";

type Run = Parameters<typeof createConnectionStore>[0]["run"];

function setup(over: { run?: Run; fetch?: typeof fetch } = {}) {
  const mctx = createTestModuleContext();
  coreMigration1.up(mctx.db);
  for (const m of dashboardMigrations()) m.up(mctx.db);
  const calls: string[][] = [];
  const run: Run =
    over.run ??
    (async (_cmd, args) => {
      calls.push(args as string[]);
      return { code: 0, stdout: "gho_x\n", stderr: "", timedOut: false, capped: false, aborted: false };
    });
  const requests: { url: string; init?: RequestInit }[] = [];
  const fetchFn: typeof fetch =
    over.fetch ??
    ((async (url: unknown, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return new Response(JSON.stringify({ displayName: "Ada" }));
    }) as typeof fetch);
  let n = 0;
  const store = createConnectionStore({ db: mctx.db, vault: mctx.vault, fetch: fetchFn, run, randomId: () => `00000000000${n++}`.slice(-12) });
  return { mctx, store, calls, requests };
}

describe("authHeader and gh host", () => {
  test("jira with a user is basic, without is bearer", () => {
    expect(authHeader({ user: "a@b.c", token: "t" }, "jira")).toBe(`Basic ${btoa("a@b.c:t")}`);
    expect(authHeader({ token: "pat" }, "jira")).toBe("Bearer pat");
    expect(authHeader({ token: "g" }, "github")).toBe("Bearer g");
  });
  test("hostname only for Enterprise", () => {
    expect(ghHostname("https://api.github.com")).toBeUndefined();
    expect(ghHostname("https://ghe.corp.com/api/v3")).toBe("ghe.corp.com");
  });
});

describe("save", () => {
  test("defaults, trailing slash, token only in the vault", async () => {
    const { store, mctx } = setup();
    const gh = await store.save({ type: "github", name: " GH ", baseUrl: "" });
    expect(gh).toEqual({ id: "000000000000", type: "github", name: "GH", baseUrl: "https://api.github.com", hasToken: false });
    const j = await store.save({ type: "jira", name: "J", baseUrl: "https://j.io///", user: "a@b.c", token: "secret" });
    expect(j.baseUrl).toBe("https://j.io");
    expect(j.hasToken).toBe(true);
    expect(JSON.stringify(store.list())).not.toContain("secret");
    expect(mctx.vaultValues.get(`dashboardConnections:${j.id}:token`)).toBe("secret");
  });

  test("validation texts", async () => {
    const { store } = setup();
    await expect(store.save({ type: "x", name: "n" })).rejects.toMatchObject({ code: "dashboardInvalid", message: "Choose Jira, GitHub or Todoist." });
    await expect(store.save({ type: "jira", name: "  " })).rejects.toMatchObject({ message: "Enter a name." });
    await expect(store.save({ type: "jira", name: "J", baseUrl: "" })).rejects.toMatchObject({ message: "Enter a valid http(s) address." });
    await expect(store.save({ type: "jira", name: "J", baseUrl: "ftp://x.io" })).rejects.toMatchObject({ message: "Enter a valid http(s) address." });
    await expect(store.save({ id: "nope", name: "J" })).rejects.toMatchObject({ code: "dashboardNotFound", message: "This connection no longer exists." });
  });

  test("limit of 50", async () => {
    const { store } = setup();
    for (let i = 0; i < 50; i++) await store.save({ type: "todoist", name: `T${i}` });
    await expect(store.save({ type: "todoist", name: "one more" })).rejects.toMatchObject({ message: "Too many connections." });
    expect(store.list()).toHaveLength(50);
  });

  test("update keeps the token on empty, type is immutable, clearToken removes it", async () => {
    const { store, mctx } = setup();
    const c = await store.save({ type: "jira", name: "J", baseUrl: "https://j.io", token: "t1" });
    const u = await store.save({ id: c.id, type: "github", name: "J2", baseUrl: "https://j2.io", token: "" });
    expect(u).toMatchObject({ type: "jira", name: "J2", baseUrl: "https://j2.io", hasToken: true });
    expect(mctx.vaultValues.get(`dashboardConnections:${c.id}:token`)).toBe("t1");
    const cleared = await store.save({ id: c.id, name: "J2", baseUrl: "https://j2.io", clearToken: true });
    expect(cleared.hasToken).toBe(false);
    expect(mctx.vaultValues.size).toBe(0);
  });

  test("onChange after save and remove; remove deletes the token", async () => {
    const { store, mctx } = setup();
    const seen: string[] = [];
    store.onChange((t) => seen.push(t));
    const c = await store.save({ type: "jira", name: "J", baseUrl: "https://j.io", token: "t" });
    await store.remove(c.id);
    await store.remove("unknown");
    expect(seen).toEqual(["jira", "jira"]);
    expect(store.list()).toEqual([]);
    expect(mctx.vaultValues.size).toBe(0);
  });
});

describe("resolve", () => {
  test("first of a type by position, none is not-configured", async () => {
    const { store } = setup();
    await expect(store.resolve("jira")).rejects.toMatchObject({ code: "source-not-configured", message: "The connection is not set up." });
    expect(store.has("jira")).toBe(false);
    const a = await store.save({ type: "jira", name: "A", baseUrl: "https://a.io", user: "u@x.y", token: "ta" });
    await store.save({ type: "jira", name: "B", baseUrl: "https://b.io", token: "tb" });
    expect(store.has("jira")).toBe(true);
    const r = await store.resolve("jira");
    expect(r.id).toBe(a.id);
    expect(r.token).toBe("ta");
    expect(r.headers).toEqual({ Authorization: `Basic ${btoa("u@x.y:ta")}`, Accept: "application/json", "User-Agent": "Kedalion" });
  });

  test("a type without token fails; the first of that type only", async () => {
    const { store } = setup();
    await store.save({ type: "todoist", name: "T" });
    await expect(store.resolve("todoist")).rejects.toMatchObject({ code: "source-not-configured", message: "The connection has no token." });
  });

  test("github falls back to gh once, cached, dropped by dropToken, save and test", async () => {
    const { store, calls } = setup();
    const c = await store.save({ type: "github", name: "GH", baseUrl: "https://ghe.corp.com/api/v3" });
    expect((await store.resolve("github")).token).toBe("gho_x");
    await store.resolve("github");
    expect(calls).toEqual([["auth", "token", "--hostname", "ghe.corp.com"]]);
    store.dropToken("https://ghe.corp.com/api/v3");
    await store.resolve("github");
    expect(calls).toHaveLength(2);
    await store.save({ id: c.id, name: "GH", baseUrl: "https://ghe.corp.com/api/v3" });
    await store.resolve("github");
    expect(calls).toHaveLength(3);
    await store.test(c.id);
    expect(calls).toHaveLength(4);
  });

  test("github.com passes no hostname and a stored token wins", async () => {
    const { store, calls } = setup();
    await store.save({ type: "github", name: "GH" });
    await store.resolve("github");
    expect(calls).toEqual([["auth", "token"]]);
    const c = store.list()[0]!;
    await store.save({ id: c.id, name: "GH", token: "own" });
    expect((await store.resolve("github")).token).toBe("own");
    expect(calls).toHaveLength(1);
  });

  test("gh missing and gh without a token", async () => {
    const missing = setup({
      run: async () => {
        throw new Error("ENOENT");
      },
    });
    await missing.store.save({ type: "github", name: "GH" });
    await expect(missing.store.resolve("github")).rejects.toMatchObject({ code: "source-not-configured", message: "The GitHub CLI (gh) is not installed." });
    const failed = setup({ run: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false, capped: false, aborted: false }) });
    await failed.store.save({ type: "github", name: "GH" });
    await expect(failed.store.resolve("github")).rejects.toMatchObject({ message: "The GitHub CLI (gh) has no token; run gh auth login." });
  });
});

describe("test", () => {
  test("returns the user and calls the endpoint of the type", async () => {
    const { store, requests } = setup();
    const c = await store.save({ type: "jira", name: "J", baseUrl: "https://j.io", user: "a@b.c", token: "t" });
    expect(await store.test(c.id)).toEqual({ ok: true, user: "Ada" });
    expect(requests[0]!.url).toBe("https://j.io/rest/api/2/myself");
    const t = await store.save({ type: "todoist", name: "T", token: "x" });
    await store.test(t.id);
    expect(requests[1]!.url).toBe("https://api.todoist.com/api/v1/projects?limit=1");
  });

  test("unknown id, auth failure and offline are results, not rejections", async () => {
    const { store } = setup({ fetch: (async () => new Response("no", { status: 401 })) as unknown as typeof fetch });
    expect(await store.test("nope")).toEqual({ ok: false, error: { code: "source-not-configured", message: "The connection is not set up." } });
    const c = await store.save({ type: "jira", name: "J", baseUrl: "https://j.io", token: "bad" });
    expect(await store.test(c.id)).toMatchObject({ ok: false, error: { code: "source-auth" } });
    const off = setup({
      fetch: (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch,
    });
    const o = await off.store.save({ type: "jira", name: "J", baseUrl: "https://j.io", token: "t" });
    expect(await off.store.test(o.id)).toEqual({ ok: false, error: { code: "source-offline", message: "The service is not reachable." } });
  });
});

describe("routes", () => {
  test("missing id and the four routes", async () => {
    const { store } = setup();
    const routes = connectionRoutes(() => store);
    expect(routes.map((r) => r.def.id)).toEqual(["dashboard.connections.list", "dashboard.connections.save", "dashboard.connections.delete", "dashboard.connections.test"]);
    const by = (id: string) => routes.find((r) => r.def.id === id)!;
    const ctx = { signal: new AbortController().signal } as never;
    const saved = (await by("dashboard.connections.save").handler({ type: "todoist", name: "T", token: "x" }, ctx)) as { id: string };
    expect(await by("dashboard.connections.list").handler({}, ctx)).toHaveLength(1);
    await expect(Promise.resolve(by("dashboard.connections.delete").handler({}, ctx))).rejects.toMatchObject({ message: "No connection was specified." });
    await by("dashboard.connections.delete").handler({ id: saved.id }, ctx);
    expect(store.list()).toEqual([]);
  });
});
