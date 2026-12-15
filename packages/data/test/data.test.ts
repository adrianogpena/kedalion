import { describe, expect, test } from "bun:test";
import { AppError, buildConfigSchema, defaultsOf } from "@kedalion/contract";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { containsPath, dataModule, dataRoutes, dataSettings, parseOracleUrl, projectForCwd, resolveCallerProject, setDataHooks, urlHostAllowed, validateHosts } from "../src";

function setup(config: Record<string, unknown> = {}) {
  const mctx = createTestModuleContext({ modules: [dataModule], config });
  coreMigration1.up(mctx.db);
  for (const m of mctx.registry.migrations) if (m.owner === "data") m.up(mctx.db);
  void dataModule.start!(mctx);
  const store = mctx.ctx.stores.data!;
  const call = async (id: string, input: unknown = {}) => {
    const r = dataRoutes.find((x) => x.def.id === id)!;
    return (await r.handler(r.def.input.parse(input), {} as never)) as any;
  };
  const fails = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      return e as AppError;
    }
    throw new Error("did not fail");
  };
  return { mctx, store, call, fails };
}

describe("parseOracleUrl", () => {
  const ok: [string, string, number, string?, string?][] = [
    ["jdbc:oracle:thin:@db.example.com:1521/ORCL", "db.example.com:1521/ORCL", 1521, "ORCL"],
    ["oracle:thin:@db:1522/svc", "db:1522/svc", 1522, "svc"],
    ["ORACLE:THIN:@db:1522/svc", "db:1522/svc", 1522, "svc"],
    ["@//db:1530/svc", "db:1530/svc", 1530, "svc"],
    ["@//db/svc", "db:1521/svc", 1521, "svc"],
    ["db:1521/svc.example", "db:1521/svc.example", 1521, "svc.example"],
    ["db/svc", "db:1521/svc", 1521, "svc"],
    ["  jdbc:oracle:thin:@10.0.0.5:1521/svc  ", "10.0.0.5:1521/svc", 1521, "svc"],
    ["oracle:thin:@[::1]:1521/svc", "[::1]:1521/svc", 1521, "svc"],
  ];
  for (const [input, cs, port, service] of ok) {
    test(`accepts ${input}`, () => {
      const r = parseOracleUrl(input);
      expect(r.connectString).toBe(cs);
      expect(r.port).toBe(port);
      expect(r.service).toBe(service);
    });
  }

  test("SID form gives a descriptor", () => {
    const r = parseOracleUrl("jdbc:oracle:thin:@db:1521:XE");
    expect(r.sid).toBe("XE");
    expect(r.connectString).toBe("(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db)(PORT=1521))(CONNECT_DATA=(SID=XE)))");
  });

  const bad = [
    "",
    "   ",
    "x".repeat(301),
    "oracle:thin:@db/svc",
    "@db/svc",
    "oracle:thin:@//db:1521:XE",
    "oracle:thin:@db:XE",
    "db:0/svc",
    "db:65536/svc",
    "db:1521/",
    "db:1521/bad name",
    "db:1521/svc?x=1",
    "(DESCRIPTION=(ADDRESS=(HOST=db)))",
    "tnsalias",
    "999.1.1.1:1521/svc",
    "1.2.3:1521/svc",
    "-bad.host:1521/svc",
    "bad-.host:1521/svc",
    "[nope]:1521/svc",
    "db:1521/" + "s".repeat(129),
  ];
  for (const input of bad) {
    test(`refuses ${input.slice(0, 40)}`, () => {
      try {
        parseOracleUrl(input);
      } catch (e) {
        expect((e as AppError).code).toBe("badDbUrl");
        expect((e as AppError).message).toBe("Use oracle:thin:@host:port/service.");
        return;
      }
      throw new Error("accepted");
    });
  }
});

describe("connections", () => {
  const conn = { name: "Test", url: "oracle:thin:@db:1521/svc", user: "scott", password: "tiger" };

  test("creates, lists, never returns the password", async () => {
    const { call, store, mctx } = setup();
    const saved = await call("data.connections.save", conn);
    expect(saved.id).toMatch(/^[0-9a-f]{12}$/);
    expect(saved.password).toEqual({ set: true });
    expect(JSON.stringify(await call("data.connections.list"))).not.toContain("tiger");
    expect(mctx.vaultValues.get(`dbConnections:${saved.id}:password`)).toBe("tiger");
    expect(await store.connections.resolvePassword(saved.id)).toBe("tiger");
    expect(store.connections.getByName("test")?.id).toBe(saved.id);
    expect(store.connections.get(saved.id)?.password).toEqual({ ref: `dbConnections:${saved.id}:password` });
  });

  test("validation texts", async () => {
    const { call, fails } = setup();
    expect((await fails(call("data.connections.save", { ...conn, name: " " }))).message).toBe("The name must have 1 to 80 characters.");
    expect((await fails(call("data.connections.save", { ...conn, name: "x".repeat(81) }))).code).toBe("dbBadName");
    expect((await fails(call("data.connections.save", { ...conn, url: "nope" }))).code).toBe("badDbUrl");
    expect((await fails(call("data.connections.save", { ...conn, user: "a b" }))).message).toBe(
      "The user must have 1 to 128 characters, without spaces.",
    );
    expect((await fails(call("data.connections.save", { ...conn, password: "p".repeat(1025) }))).message).toBe(
      "The password may have at most 1024 characters.",
    );
    expect((await fails(call("data.connections.save", { ...conn, id: "ffffffffffff" }))).code).toBe("recordNotFound");
  });

  test("duplicate names and the limit of 100", async () => {
    const { call, fails } = setup();
    await call("data.connections.save", conn);
    expect((await fails(call("data.connections.save", { ...conn, name: "TEST" }))).code).toBe("duplicateName");
    for (let i = 1; i < 100; i++) await call("data.connections.save", { ...conn, name: `c${i}` });
    const e = await fails(call("data.connections.save", { ...conn, name: "one more" }));
    expect(e.code).toBe("tooManyRecords");
    expect(e.message).toBe("The limit of 100 was reached.");
  });

  test("secret rules: keep, replace, clear, passwordRequired", async () => {
    const { call, fails, mctx } = setup();
    const a = await call("data.connections.save", conn);
    const ref = `dbConnections:${a.id}:password`;
    await call("data.connections.save", { id: a.id, ...conn, password: undefined, name: "Renamed" });
    expect(mctx.vaultValues.get(ref)).toBe("tiger");
    const e = await fails(call("data.connections.save", { id: a.id, name: "Renamed", url: "db2:1521/svc", user: "scott" }));
    expect(e.code).toBe("passwordRequired");
    expect(e.message).toBe("Enter the password again after changing the URL or user.");
    const moved = await call("data.connections.save", { id: a.id, name: "Renamed", url: "db2:1521/svc", user: "scott", password: "new" });
    expect(moved.password).toEqual({ set: true });
    expect(mctx.vaultValues.get(ref)).toBe("new");
    const cleared = await call("data.connections.save", { id: a.id, name: "Renamed", url: "db2:1521/svc", user: "scott", password: "" });
    expect(cleared.password).toEqual({ set: false });
    expect(mctx.vaultValues.has(ref)).toBe(false);
    await call("data.connections.save", { id: a.id, name: "Renamed", url: "db3:1521/svc", user: "other" });
  });

  test("pending transaction refuses url change and delete; closes sessions on change", async () => {
    const { call, fails } = setup();
    const closed: string[] = [];
    setDataHooks({ hasPending: () => true, closeSessions: (id, why) => void closed.push(`${id}:${why}`) });
    try {
      const a = await call("data.connections.save", conn);
      const e = await fails(call("data.connections.save", { id: a.id, ...conn, url: "db2:1521/svc" }));
      expect(e.code).toBe("dbPending");
      expect((await fails(call("data.connections.delete", { id: a.id }))).message).toBe(
        "Commit or roll back the pending transaction of this connection first.",
      );
      await call("data.connections.save", { id: a.id, ...conn, password: "other" });
      expect(closed).toEqual([`${a.id}:changed`]);
    } finally {
      setDataHooks({ hasPending: () => false, closeSessions: () => {} });
    }
  });

  test("delete removes the secret and nulls defaults", async () => {
    const { call, mctx, store } = setup();
    const a = await call("data.connections.save", conn);
    const p = await mctx.ctx.stores.projects.create({ name: "P", path: import.meta.dir });
    await call("data.defaults.save", { projectId: p.id, connection: a.id, kubeContext: "ctx" });
    await call("data.connections.delete", { id: a.id });
    expect(mctx.vaultValues.size).toBe(0);
    expect(store.connections.list()).toEqual([]);
    expect(store.defaults.forProject(p.id)).toEqual({ connectionId: null, environmentId: null, kubeContext: "ctx", kubeNamespace: null });
    await call("data.defaults.save", { projectId: p.id, kubeContext: null });
    expect(store.defaults.forProject(p.id)).toBeUndefined();
    expect((await call("data.defaults.list")).defaults).toEqual([
      { projectId: p.id, name: "P", path: import.meta.dir, connection: null, environment: null, kubeContext: null, kubeNamespace: null },
    ]);
  });
});

describe("environments", () => {
  const vars = [
    { name: "baseUrl", value: "https://API.Example.com:8443/v1", enabled: true },
    { name: "token", secret: true, value: "s3cret", enabled: true },
  ];

  test("save stores secrets in the vault and default hosts", async () => {
    const { call, mctx, store } = setup();
    const e = await call("data.environments.save", { name: "dev", vars });
    expect(e.id).toMatch(/^[0-9a-f]{12}$/);
    expect(e.hosts).toEqual(["api.example.com:8443"]);
    expect(e.vars).toEqual([
      { name: "baseUrl", value: "https://API.Example.com:8443/v1", secret: false, enabled: true },
      { name: "token", value: "", secret: true, enabled: true, set: true },
    ]);
    expect(JSON.stringify(await call("data.environments.list"))).not.toContain("s3cret");
    expect(mctx.vaultValues.get(`environments:${e.id}:token`)).toBe("s3cret");
    expect(await store.environments.resolveSecret(e.id, "token")).toBe("s3cret");
    expect(await store.environments.resolveSecret(e.id, "baseUrl")).toBeUndefined();
    expect(mctx.published.some((m) => m.name === "environment.changed")).toBe(true);
  });

  test("an explicit empty hosts list stays empty; later saves keep stored hosts", async () => {
    const { call } = setup();
    const e = await call("data.environments.save", { name: "dev", hosts: [], vars });
    expect(e.hosts).toEqual([]);
    const f = await call("data.environments.save", { id: e.id, name: "dev", vars });
    expect(f.hosts).toEqual([]);
  });

  test("rename moves the vault entry, no value keeps it, empty clears it", async () => {
    const { call, mctx } = setup();
    const e = await call("data.environments.save", { name: "dev", vars });
    const renamed = await call("data.environments.save", {
      id: e.id,
      name: "dev",
      vars: [{ name: "apiToken", from: "token", secret: true }],
    });
    expect(renamed.vars[0].set).toBe(true);
    expect([...mctx.vaultValues.keys()]).toEqual([`environments:${e.id}:apiToken`]);
    expect(mctx.vaultValues.get(`environments:${e.id}:apiToken`)).toBe("s3cret");
    const cleared = await call("data.environments.save", { id: e.id, name: "dev", vars: [{ name: "apiToken", secret: true, value: "" }] });
    expect(cleared.vars[0].set).toBe(false);
    expect(mctx.vaultValues.size).toBe(0);
  });

  test("turning a secret plain or removing it drops the entry", async () => {
    const { call, mctx } = setup();
    const e = await call("data.environments.save", { name: "dev", vars });
    await call("data.environments.save", { id: e.id, name: "dev", vars: [{ name: "token", value: "plain" }] });
    expect(mctx.vaultValues.size).toBe(0);
  });

  test("validation texts", async () => {
    const { call, fails } = setup();
    const t = async (body: object) => fails(call("data.environments.save", { name: "dev", vars: [], ...body }));
    expect((await t({ name: "" })).code).toBe("badEnvironmentName");
    expect((await t({ name: "$x" })).message).toBe("The name must have 1 to 80 characters.");
    expect((await t({ vars: [{ name: "1bad" }] })).message).toBe(
      "A variable name may have letters, digits, _ . and -, and starts with a letter or _.",
    );
    expect((await t({ vars: [{ name: "a" }, { name: "a" }] })).message).toBe("Two variables have the same name.");
    expect((await t({ vars: [{ name: "a", value: "x".repeat(8193) }] })).message).toBe("A variable value may have at most 8192 characters.");
    expect((await t({ vars: Array.from({ length: 201 }, (_, i) => ({ name: `v${i}` })) })).message).toBe(
      "An environment may have at most 200 variables.",
    );
    expect((await t({ hosts: ["bad host"] })).message).toBe("Use host or host:port; a wildcard may only start the name as *.");
    expect((await t({ hosts: ["a.com", "A.com"] })).message).toBe("This host is already listed.");
    expect((await t({ hosts: Array.from({ length: 51 }, (_, i) => `h${i}.com`) })).message).toBe("An environment may list at most 50 hosts.");
    expect((await t({ id: "ffffffffffff" })).code).toBe("recordNotFound");
  });

  test("limit of 100 environments", async () => {
    const { call, fails } = setup();
    for (let i = 0; i < 100; i++) await call("data.environments.save", { name: `e${i}`, vars: [] });
    expect((await fails(call("data.environments.save", { name: "more", vars: [] }))).code).toBe("tooManyRecords");
  });

  test("test: not set, host not listed, OK", async () => {
    const { call } = setup();
    const e = await call("data.environments.save", { name: "dev", hosts: ["other.com"], vars: [{ ...vars[0] }, { name: "token", secret: true }] });
    expect(await call("data.environments.test", { id: e.id })).toEqual({ ok: false, code: "secretsNotSet", message: "Not set: token." });
    await call("data.environments.save", { id: e.id, name: "dev", hosts: ["other.com"], vars: [{ ...vars[0] }, { name: "token", secret: true, value: "abcdef" }] });
    expect(await call("data.environments.test", { id: e.id })).toEqual({
      ok: false,
      code: "hostNotListed",
      message: "Host api.example.com:8443 is not in the list.",
    });
    await call("data.environments.save", { id: e.id, name: "dev", hosts: ["*.example.com"], vars: [{ ...vars[0] }] });
    expect(await call("data.environments.test", { id: e.id })).toEqual({ ok: true, message: "OK." });
  });

  test("delete removes secrets, nulls defaults, clears explorer.curlEnvironment, publishes", async () => {
    const { call, mctx, store } = setup();
    const e = await call("data.environments.save", { name: "dev", vars });
    const p = await mctx.ctx.stores.projects.create({ name: "P", path: import.meta.dir });
    await call("data.defaults.save", { projectId: p.id, environment: e.id });
    (mctx.config as { get(): unknown }).get = () => ({ explorer: { curlEnvironment: e.id } });
    let patched: unknown;
    mctx.config.patch = async (patch) => {
      patched = patch;
      return {};
    };
    mctx.published.length = 0;
    await call("data.environments.delete", { id: e.id });
    expect(mctx.vaultValues.size).toBe(0);
    expect(store.environments.list()).toEqual([]);
    expect(store.defaults.forProject(p.id)).toBeUndefined();
    expect(patched).toEqual({ explorer: { curlEnvironment: "" } });
    expect(mctx.published).toEqual([{ name: "environment.changed", data: { id: e.id } }]);
  });
});

describe("hosts", () => {
  test("allow rules", () => {
    expect(urlHostAllowed(["api.example.com"], "https://api.example.com:9/x")).toBe(true);
    expect(urlHostAllowed(["api.example.com:443"], "https://api.example.com/x")).toBe(true);
    expect(urlHostAllowed(["api.example.com:8443"], "https://api.example.com/x")).toBe(false);
    expect(urlHostAllowed(["*.example.com"], "https://a.b.example.com")).toBe(true);
    expect(urlHostAllowed(["*.example.com"], "https://example.com")).toBe(false);
    expect(urlHostAllowed(["[::1]:3000"], "http://[::1]:3000/")).toBe(true);
  });
  test("validateHosts lower-cases and refuses inner wildcards", () => {
    expect(validateHosts([" API.Example.com:8080 ", "*.x.org"])).toEqual(["api.example.com:8080", "*.x.org"]);
    expect(() => validateHosts(["a.*.com"])).toThrow();
    expect(() => validateHosts(["a.com:0"])).toThrow();
    expect(() => validateHosts(["*"])).toThrow();
  });
});

describe("logs", () => {
  const sql = (n: number, over: object = {}) => ({
    source: "mcp" as const,
    caller: "l1",
    write: false,
    connectionId: "c1",
    sql: `select ${n} from dual`,
    at: n,
    ms: 1,
    rows: 1,
    error: null,
    ...over,
  });

  test("rings of 500 per source and write flag, newest first", () => {
    const { store, call } = setup();
    for (let i = 0; i < 510; i++) store.sqlLog.append(sql(i));
    for (let i = 0; i < 3; i++) store.sqlLog.append(sql(i, { write: true }));
    store.sqlLog.append(sql(0, { source: "ui" }));
    return call("data.log.list", { kind: "sql", source: "mcp" }).then(async (r) => {
      expect(r.rows.length).toBe(503);
      expect(r.rows.filter((x: any) => !x.write).length).toBe(500);
      expect(r.rows[0].write).toBe(true);
      const reads = r.rows.filter((x: any) => !x.write);
      expect(reads[0].at).toBe(509);
      expect(reads[499].at).toBe(10);
      expect((await call("data.log.list", { kind: "sql", source: "ui" })).rows.length).toBe(1);
    });
  });

  test("http ring, filter, delete, clear", async () => {
    const { store, call } = setup();
    const http = (n: number, over: object = {}) => ({
      source: "ui" as const,
      caller: "",
      write: false,
      environment: "dev",
      method: "GET",
      url: `https://x.com/${n}`,
      status: 200,
      ms: 1,
      reqSize: 0,
      resSize: 1,
      error: null,
      at: n,
      ...over,
    });
    for (let i = 0; i < 502; i++) store.httpLog.append(http(i));
    store.httpLog.append(http(900, { environment: "prod", url: "https://Y.com/Needle" }));
    const all = await call("data.log.list", { kind: "http", source: "ui" });
    expect(all.rows.length).toBe(500);
    const f = await call("data.log.filter", { kind: "http", source: "ui", text: "needle", environment: "prod" });
    expect(f.rows.length).toBe(1);
    expect((await call("data.log.filter", { kind: "http", source: "ui", environment: "none" })).rows).toEqual([]);
    expect(await call("data.log.delete", { kind: "http", ids: [f.rows[0].id, 999999] })).toEqual({ deleted: 1 });
    expect(await call("data.log.clear", { kind: "http", source: "mcp" })).toEqual({ deleted: 0 });
    expect(await call("data.log.clear", { kind: "http" })).toEqual({ deleted: 500 - 1 });
  });

  test("sql filter by text and connection", async () => {
    const { store, call } = setup();
    store.sqlLog.append(sql(1));
    store.sqlLog.append(sql(2, { connectionId: "c2", error: "ORA-00942" }));
    expect((await call("data.log.filter", { kind: "sql", source: "mcp", text: "ora-00942" })).rows.length).toBe(1);
    expect((await call("data.log.filter", { kind: "sql", source: "mcp", connectionId: "c1" })).rows.length).toBe(1);
  });
});

describe("project defaults", () => {
  test("validation", async () => {
    const { call, fails, mctx } = setup();
    const p = await mctx.ctx.stores.projects.create({ name: "P", path: import.meta.dir });
    expect((await fails(call("data.defaults.save", { projectId: "nope" }))).code).toBe("recordNotFound");
    expect((await fails(call("data.defaults.save", { projectId: p.id, connection: "ffffffffffff" }))).code).toBe("recordNotFound");
    expect((await fails(call("data.defaults.save", { projectId: p.id, environment: "ffffffffffff" }))).code).toBe("recordNotFound");
    expect((await fails(call("data.defaults.save", { projectId: p.id, kubeNamespace: "ns" }))).code).toBe("badRequest");
    expect((await fails(call("data.defaults.save", { projectId: p.id, kubeContext: "-bad" }))).message).toBe("Invalid context: -bad");
    expect((await fails(call("data.defaults.save", { projectId: p.id, kubeContext: "c", kubeNamespace: "Bad_NS" }))).message).toBe(
      "Invalid namespace: Bad_NS",
    );
    const saved = await call("data.defaults.save", { projectId: p.id, kubeContext: "c", kubeNamespace: "ns" });
    expect(saved).toMatchObject({ projectId: p.id, kubeContext: "c", kubeNamespace: "ns", connection: null });
  });
});

describe("caller project", () => {
  const projects = [
    { id: "a", path: "C:/work/app" },
    { id: "b", path: "C:/work/app/packages/x" },
    { id: "c", path: "C:/work/other" },
  ];
  const lookup = { cwdOf: (id: string) => ({ l1: "C:/work/app/packages/x/src", l2: "c:/WORK/app/docs", l3: "D:/elsewhere", l4: "C:/work/application" })[id] };
  const deps = { launches: () => lookup, projects: () => projects };

  test("longest containing path, case-insensitive on Windows", () => {
    expect(resolveCallerProject("l1", deps)).toBe("b");
    expect(projectForCwd("c:/WORK/app/docs", projects, true)).toBe("a");
    expect(projectForCwd("c:/WORK/app/docs", projects, false)).toBeNull();
    expect(resolveCallerProject("l3", deps)).toBeNull();
    expect(resolveCallerProject("l4", deps)).toBeNull();
    expect(resolveCallerProject("unknown", deps)).toBeNull();
  });

  test("anonymous and absent launches give null", () => {
    expect(resolveCallerProject("anonymous", deps)).toBeNull();
    expect(resolveCallerProject("l1", { launches: () => undefined, projects: () => projects })).toBeNull();
  });

  test("containsPath", () => {
    expect(containsPath("C:/a", "C:/a", true)).toBe(true);
    expect(containsPath("C:/a", "C:/a/b", true)).toBe(true);
    expect(containsPath("C:/a", "C:/ab", true)).toBe(false);
  });
});

describe("module", () => {
  test("start fills ctx.stores.data and the settings group has defaults", () => {
    const { mctx } = setup();
    expect(mctx.ctx.stores.data).toBeDefined();
    const cfg = defaultsOf(buildConfigSchema(dataSettings)) as any;
    expect(cfg.data.sql).toMatchObject({ maxRows: 1000, confirmDestructive: true });
  });

  test("maxRows range", () => {
    const schema = buildConfigSchema(dataSettings);
    expect(schema.safeParse({ data: { sql: { maxRows: 0 } } }).success).toBe(false);
    expect(schema.safeParse({ data: { sql: { maxRows: 100001 } } }).success).toBe(false);
    expect(schema.safeParse({ data: { sql: { maxRows: 100000 } } }).success).toBe(true);
  });

  test("data.mcp.status shape and vault status", async () => {
    const { call, mctx } = setup();
    mctx.db.run("insert into tool_call (id, at, tool, ok) values ('1', 1, 'sql_run', 1)");
    const s = await call("data.mcp.status");
    expect(s.servers.map((x: any) => x.key)).toEqual(["kedalion-data", "kedalion-browser"]);
    expect(s.servers[0].url).toBe("http://127.0.0.1:0/mcp/data");
    expect(s.servers[1].url).toBe("http://127.0.0.1:0/mcp/browser");
    expect(Array.isArray(s.servers[0].tools)).toBe(true);
    expect(await call("data.vault.status")).toEqual({ available: true });
  });
});
