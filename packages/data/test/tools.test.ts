import { afterEach, describe, expect, test } from "bun:test";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext } from "@kedalion/core/testing";
import { setKubectlRunner, type RunFn } from "@kedalion/kube";
import type { ToolCtx } from "@kedalion/mcp";
import { MCP_SERVERS } from "@kedalion/mcp/config";
import { instructionsFor } from "@kedalion/mcp/status";
import { dataInstructions, dataModule, dataRecent, dataRoutes, dataSources } from "../src";


const ok = (stdout: string) => ({ code: 0, stdout, stderr: "", timedOut: false, capped: false, aborted: false });
const kubeRunner = (contexts: string[], current: string): RunFn => async (_cmd, args) => (args.includes("current-context") ? ok(`${current}\n`) : ok(contexts.join("\n")));
afterEach(() => void setKubectlRunner(undefined));

function setup() {
  const mctx = createTestModuleContext({ modules: [dataModule] });
  coreMigration1.up(mctx.db);
  for (const m of mctx.registry.migrations) if (m.owner === "data") m.up(mctx.db);
  void dataModule.start!(mctx);
  const store = mctx.ctx.stores.data!;
  const call = async (id: string, input: unknown = {}) => {
    const r = dataRoutes.find((x) => x.def.id === id)!;
    return (await r.handler(r.def.input.parse(input), {} as never)) as any;
  };
  const toolCtx = (launchId: string | null, projectId: string | null = null): ToolCtx => ({
    mctx,
    callId: "c",
    signal: new AbortController().signal,
    caller: { launchId, projectId },
    log: mctx.log,
  });
  const sources = async (args: object, ctx: ToolCtx) => (await dataSources.handler(ctx, dataSources.input.parse(args))) as string;
  const recent = async (args: object, ctx: ToolCtx) => {
    const r = (await dataRecent.handler(ctx, dataRecent.input.parse(args))) as string | { text: string };
    return typeof r === "string" ? r : r.text;
  };
  return { mctx, store, call, toolCtx, sources, recent };
}

const conn = { name: "Test", url: "oracle:thin:@db:1521/svc", user: "scott", password: "tiger-pass" };
const vars = [
  { name: "baseUrl", value: "https://api.example.com" },
  { name: "long", value: "x".repeat(100) },
  { name: "token", secret: true, value: "super-secret-value" },
  { name: "unset", secret: true },
  { name: "off", value: "hidden", enabled: false },
];

describe("data_sources", () => {
  test("sections per kind, defaults marked, no secret values", async () => {
    const { mctx, call, toolCtx, sources } = setup();
    setKubectlRunner(kubeRunner(["dev", "prod"], "prod"));
    const c = await call("data.connections.save", { ...conn, readOnlyAccount: true });
    await call("data.connections.save", { ...conn, name: "Other" });
    const e = await call("data.environments.save", { name: "dev", vars });
    const p = await mctx.ctx.stores.projects.create({ name: "P", path: import.meta.dir });
    await call("data.defaults.save", { projectId: p.id, connection: c.id, environment: e.id, kubeContext: "dev", kubeNamespace: "ns1" });

    const text = await sources({}, toolCtx("l1", p.id));
    const [sql, rest, kube] = text.split("\n\n");
    expect(sql).toBe(
      [
        "== sql ==",
        "name\turl\tuser\treadOnlyAccount\tprojectDefault\tdefault",
        "Test\toracle:thin:@db:1521/svc\tscott\tyes\tyes\tno",
        "Other\toracle:thin:@db:1521/svc\tscott\tno\tno\tno",
      ].join("\n"),
    );
    expect(rest).toBe(
      `== rest ==\ndev [hosts: api.example.com]: baseUrl=https://api.example.com, long=${"x".repeat(80)}…, token=<secret set>, unset=<secret unset> [project default]`,
    );
    expect(kube).toBe("== kube ==\n  dev [project default, namespace ns1]\n* prod");
    expect(text).not.toContain("tiger-pass");
    expect(text).not.toContain("super-secret-value");
    expect(text).not.toContain("hidden");
  });

  test("kind filter and no marks without a project", async () => {
    const { call, toolCtx, sources } = setup();
    await call("data.connections.save", conn);
    const text = await sources({ kind: "sql" }, toolCtx("l1"));
    expect(text).toBe("== sql ==\nname\turl\tuser\treadOnlyAccount\tprojectDefault\tdefault\nTest\toracle:thin:@db:1521/svc\tscott\tno\tno\tno");
    expect(dataSources.input.safeParse({ kind: "x" }).success).toBe(false);
  });

  test("empty sections and a missing kubectl", async () => {
    const { toolCtx, sources } = setup();
    setKubectlRunner(async () => {
      throw new Error("spawn");
    });
    const text = await sources({}, toolCtx(null));
    expect(text).toBe(
      "== sql ==\nNo saved connections. The user adds one in Settings > Data.\n\n== rest ==\nNo environments. {{$uuid}}, {{$timestamp}}, {{$isoTimestamp}} and {{$randomInt}} still work.\n\n== kube ==\nkubectl is not installed or not on PATH.",
    );
    setKubectlRunner(kubeRunner([], ""));
    expect(await sources({ kind: "kube" }, toolCtx(null))).toBe("== kube ==\nNo contexts.");
  });
});

describe("data_recent", () => {
  test("only the caller's rows, masked, newest first, with filters", async () => {
    const { store, toolCtx, recent } = setup();
    const base = Date.UTC(2026, 0, 1, 12);
    const sql = (caller: string, at: number, text: string, write = false, source: "ui" | "mcp" = "mcp") =>
      store.sqlLog.append({ source, caller, write, connectionId: "gone", sql: text, at, ms: 5, rows: 3, error: null });
    sql("l1", base + 1, "select 1\nfrom dual");
    sql("l2", base + 2, "select 'other caller'");
    sql("l1", base + 3, "update t set a = 1", true);
    sql("l1", base + 4, "select 'ui row'", false, "ui");
    sql("anonymous", base + 5, "select 'anon'");
    store.httpLog.append({ source: "mcp", caller: "l1", write: false, environment: "", method: "GET", url: "http://x/{{token}}", status: 200, ms: 7, reqSize: 0, resSize: 1, error: null, at: base + 6 });
    store.httpLog.append({ source: "mcp", caller: "l1", write: true, environment: "dev", method: "POST", url: "http://x/y", status: 0, ms: 9, reqSize: 0, resSize: 0, error: "httpFailed", at: base + 7 });
    store.httpLog.append({ source: "mcp", caller: "l2", write: false, environment: "", method: "GET", url: "http://other", status: 200, ms: 1, reqSize: 0, resSize: 0, error: null, at: base + 8 });

    const all = (await recent({}, toolCtx("l1"))).split("\n");
    expect(all[0]).toBe("[recent] 4 call(s) of this session");
    expect(all.slice(1).map((l) => l.split("\t").slice(1, 2)[0])).toEqual(["http", "http", "sql", "sql"]);
    expect(all[1]!.endsWith("\thttp\tdev\twrite\t9 ms\thttpFailed\tPOST http://x/y")).toBe(true);
    expect(all[2]!.endsWith("\thttp\t-\tread\t7 ms\t200\tGET http://x/{{token}}")).toBe(true);
    expect(all[3]!.endsWith("\tsql\tgone\twrite\t5 ms\t3\tupdate t set a = 1")).toBe(true);
    expect(all[4]!.endsWith("\tselect 1 from dual")).toBe(true);
    expect(all.join("\n")).not.toContain("other");
    expect(all.join("\n")).not.toContain("ui row");

    expect((await recent({ writesOnly: true }, toolCtx("l1"))).split("\n")).toHaveLength(3);
    expect((await recent({ kind: "sql", limit: 1 }, toolCtx("l1"))).split("\n")).toHaveLength(2);
    expect(await recent({ kind: "sql" }, toolCtx(null))).toContain("select 'anon'");
    expect(await recent({}, toolCtx("l3"))).toBe("No calls recorded for this session.");
  });
});

describe("instructions", () => {
  test("the defaults paragraph only for a caller with defaults", async () => {
    const { mctx, store, call } = setup();
    const c = await call("data.connections.save", conn);
    const e = await call("data.environments.save", { name: "dev", vars: [] });
    const p = await mctx.ctx.stores.projects.create({ name: "P", path: import.meta.dir });
    const q = await mctx.ctx.stores.projects.create({ name: "Q", path: import.meta.dir + "/.." });
    expect(dataInstructions(store, p.id)).not.toContain("This project's defaults");
    await call("data.defaults.save", { projectId: p.id, connection: c.id, environment: e.id, kubeContext: "ctx", kubeNamespace: "ns" });
    const text = instructionsFor(MCP_SERVERS.data, p.id);
    expect(text).toContain(
      "This project's defaults, set by the user: SQL connection Test; REST environment dev; Kubernetes context ctx, namespace ns. Use them for reads without asking. They are no permission to write to a database the user did not name in this conversation.",
    );
    expect(text.indexOf("Discovery")).toBeLessThan(text.indexOf("SQL (sql_*)"));
    expect(text.indexOf("SQL (sql_*)")).toBeLessThan(text.indexOf("REST (rest_*)"));
    expect(text.indexOf("REST (rest_*)")).toBeLessThan(text.indexOf("Kubernetes (kube_*"));
    expect(instructionsFor(MCP_SERVERS.data, q.id)).not.toContain("defaults");
    expect(instructionsFor(MCP_SERVERS.data, null)).not.toContain("defaults");
    await call("data.connections.delete", { id: c.id });
    expect(instructionsFor(MCP_SERVERS.data, p.id)).toContain("set by the user: REST environment dev; Kubernetes context ctx, namespace ns.");
  });
});
