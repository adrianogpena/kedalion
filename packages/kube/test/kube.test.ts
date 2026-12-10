import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCallerResolver } from "@kedalion/mcp";
import { createToolHarness } from "@kedalion/mcp/testing";
import type { RunResult } from "@kedalion/proc";
import { kubeModule } from "../src/module";
import { clearApiResourceCache, setKubectlRunner, type RunFn } from "../src/runner";

const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "", timedOut: false, capped: false, aborted: false });
const fail = (stderr: string, code = 1): RunResult => ({ code, stdout: "", stderr, timedOut: false, capped: false, aborted: false });

let calls: string[][];
let answer: (argv: string[]) => RunResult | Promise<RunResult>;
let prev: RunFn;
const h = createToolHarness([kubeModule]);
const base = { context: "ctx1", namespace: "ns1" };

beforeEach(() => {
  calls = [];
  answer = () => ok("");
  clearApiResourceCache();
  prev = setKubectlRunner(async (cmd, args) => {
    expect(cmd).toBe("kubectl");
    calls.push([...args]);
    return answer([...args]);
  });
});
afterEach(() => void setKubectlRunner(prev));

const text = (r: Awaited<ReturnType<typeof h.call>>) => h.text(r);

describe("kube_secret", () => {
  test("needs context and namespace and names the project default", async () => {
    let r = await h.call("kube_secret", { name: "s", namespace: "ns1" });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("invalid_args: Missing argument: context. Ask the user which one to use; do not choose it.");
    r = await h.call("kube_secret", { name: "s", context: "ctx1" });
    expect(text(r)).toContain("Missing argument: namespace.");
    expect(calls).toHaveLength(0);

    (h.mctx.ctx.stores as any).data = { defaults: { forProject: () => ({ kubeContext: "dev", kubeNamespace: "app" }) } };
    setCallerResolver(() => "p1");
    r = await h.call("kube_secret", { name: "s" }, { launchId: "l1" });
    expect(text(r)).toContain("Missing argument: context. Ask the user which one to use; do not choose it. Project default: dev, namespace app.");
    setCallerResolver(() => null);
  });

  test("decodes values, marks binary, filters and reports missing keys", async () => {
    const data = { user: Buffer.from("bob").toString("base64"), blob: Buffer.from([0xff, 0xfe, 0x00]).toString("base64") };
    answer = () => ok(JSON.stringify({ data }));
    expect(text(await h.call("kube_secret", { ...base, name: "db" }))).toBe("user=bob\nblob=<binary 3 bytes>");
    expect(calls[0]).toEqual(["--context", "ctx1", "-n", "ns1", "get", "secret", "db", "-o", "json"]);
    expect(text(await h.call("kube_secret", { ...base, name: "db", keys: ["user", "nope"] }))).toBe("user=bob\nnope: missing (keys: user, blob)");
    answer = () => ok("{}");
    expect(text(await h.call("kube_secret", { ...base, name: "db" }))).toBe("The secret has no data.");
  });
});

describe("kube_get", () => {
  test("lists with selectors and trims with select", async () => {
    answer = () => ok("NAME READY\napi-1 1/1\nweb-1 0/1\n");
    const r = await h.call("kube_get", { ...base, kind: "pods", selector: "app=x", fieldSelector: "status.phase=Running", grep: "web" });
    expect(text(r)).toBe("api-1 1/1\nweb-1 0/1".split("\n").join("\n"));
    expect(calls[0]).toEqual(["--context", "ctx1", "-n", "ns1", "get", "pods", "-l", "app=x", "--field-selector", "status.phase=Running", "-o", "wide"]);

    answer = () => ok("");
    expect(text(await h.call("kube_get", { ...base, kind: "pods" }))).toBe("No resources found.");
    answer = () => ok("NAME\na\n");
    expect(text(await h.call("kube_get", { ...base, kind: "pods", grep: "zzz" }))).toBe("No matching lines.");

    const pod = { metadata: { name: "p", managedFields: [1], annotations: { "kubectl.kubernetes.io/last-applied-configuration": "{}", keep: "1" } }, status: { phase: "Running" } };
    answer = () => ok(JSON.stringify(pod));
    const full = text(await h.call("kube_get", { ...base, kind: "pods", name: "p" }));
    expect(full).not.toContain("managedFields");
    expect(full).not.toContain("last-applied");
    expect(full).toContain('"keep": "1"');
    expect(calls.at(-1)).toContain("json");
    expect(text(await h.call("kube_get", { ...base, kind: "pods", name: "p", select: "$.status.phase" }))).toBe("Running");
    expect(text(await h.call("kube_get", { ...base, kind: "pods", name: "p", select: "$.status.nope" }))).toBe("Nothing at $.status.nope.");
    answer = () => ok("not json");
    expect(text(await h.call("kube_get", { ...base, kind: "pods", name: "p" }))).toBe("not json");
  });

  test("refuses secrets and bad names", async () => {
    for (const kind of ["secret", "Secrets", "secret.v1"]) {
      const r = await h.call("kube_get", { ...base, kind });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe("kube_secret_required: Use kube_secret for secrets.");
    }
    expect(text(await h.call("kube_get", { ...base, kind: "pods; rm" }))).toBe("invalid_args: Invalid kind: pods; rm");
    expect(text(await h.call("kube_get", { ...base, kind: "pods", name: "Bad_Name" }))).toBe("invalid_args: Invalid name: Bad_Name");
    expect(text(await h.call("kube_get", { ...base, kind: "pods", selector: "a=b;c" }))).toBe("invalid_args: Invalid selector: a=b;c");
    expect(text(await h.call("kube_get", { ...base, kind: "events", fieldSelector: "a b" }))).toBe("invalid_args: Invalid fieldSelector: a b");
    expect(text(await h.call("kube_get", { context: "-x", namespace: "ns1", kind: "pods" }))).toBe("invalid_args: Invalid context: -x");
    expect(text(await h.call("kube_get", { context: "c", namespace: "Bad_NS", kind: "pods" }))).toBe("invalid_args: Invalid namespace: Bad_NS");
    expect(calls).toHaveLength(0);
  });

  test("Did you mean lists at most 5 names and is omitted when the lookup fails", async () => {
    answer = (argv) => (argv.includes("api-resources") ? ok(fixture("api-resources-name.txt")) : fail("error: the server doesn't have a resource type \"pod\""));
    let r = await h.call("kube_get", { ...base, kind: "pod" });
    expect(r.isError).toBe(true);
    const lines = text(r).split("\n");
    expect(lines[0]).toStartWith("kubectl_failed: error: the server doesn't have a resource type");
    expect(lines[1]).toMatch(/^Did you mean: pods(, [^,]+){0,4}\?$/);
    expect(lines[1]!.slice(14, -1).split(", ").length).toBeLessThanOrEqual(5);
    const before = calls.length;
    await h.call("kube_get", { ...base, kind: "pod" });
    expect(calls.slice(before).filter((a) => a.includes("api-resources"))).toHaveLength(0);

    clearApiResourceCache();
    answer = (argv) => (argv.includes("api-resources") ? fail("boom") : fail("error: the server doesn't have a resource type \"pod\""));
    r = await h.call("kube_get", { ...base, kind: "pod" });
    expect(text(r)).toBe("kubectl_failed: error: the server doesn't have a resource type \"pod\"");
  });

  test("an unknown context lists the saved ones, a missing kubectl is reported", async () => {
    answer = (argv) => (argv[0] === "config" ? ok("a\nb\n") : fail('error: context "zz" does not exist'));
    expect(text(await h.call("kube_get", { context: "zz", namespace: "ns1", kind: "pods" }))).toBe('unknown_context: Unknown context "zz". Saved: a, b');
    setKubectlRunner(async () => {
      throw new Error("spawn kubectl ENOENT");
    });
    expect(text(await h.call("kube_get", { ...base, kind: "pods" }))).toBe("kubectl_missing: kubectl is not installed or not on PATH.");
    answer = () => fail("", 3);
    setKubectlRunner(async (_c, args) => answer([...args]));
    expect(text(await h.call("kube_get", { ...base, kind: "pods" }))).toBe("kubectl_failed: kubectl exited with 3");
  });
});

describe("kube_logs", () => {
  test("builds the argument list", async () => {
    answer = () => ok("a\nb\n");
    expect(text(await h.call("kube_logs", { ...base, pod: "api-1" }))).toBe("a\nb");
    expect(calls[0]).toEqual(["--context", "ctx1", "-n", "ns1", "logs", "api-1", "--tail=200", "--all-containers=true"]);
    await h.call("kube_logs", { ...base, pod: "deployment/api", container: "app", previous: true, tail: 99999.7, since: "15m" });
    expect(calls[1]).toEqual(["--context", "ctx1", "-n", "ns1", "logs", "deployment/api", "--tail=2000", "--since=15m", "-c", "app", "--previous"]);
    await h.call("kube_logs", { ...base, pod: "api-1", tail: -5 });
    expect(calls[2]).toContain("--tail=1");
  });

  test("grep with before and after, bad since, empty output", async () => {
    answer = () => ok("l1\nl2\nERROR x\nl4\nl5\nl6\nl7\nl8\nerror y\nl10\n");
    expect(text(await h.call("kube_logs", { ...base, pod: "p", grep: "error" }))).toBe("ERROR x\n--\nerror y");
    expect(text(await h.call("kube_logs", { ...base, pod: "p", grep: "error", before: 1, after: 2 }))).toBe("l2\nERROR x\nl4\nl5\n--\nl8\nerror y\nl10");
    expect(text(await h.call("kube_logs", { ...base, pod: "p", grep: "nothing" }))).toBe("No matching lines.");
    expect(text(await h.call("kube_logs", { ...base, pod: "p", since: "90" }))).toBe("invalid_args: Invalid since: 90");
    expect(text(await h.call("kube_logs", { ...base, pod: "Bad Pod" }))).toBe("invalid_args: Invalid pod: Bad Pod");
    answer = () => ok("\n");
    expect(text(await h.call("kube_logs", { ...base, pod: "p" }))).toBe("No log lines.");
  });

  test("an unknown pod gets suggestions", async () => {
    answer = (argv) => (argv.includes("-o") ? ok("pod/api-server-1\npod/web-1\n") : fail('Error from server (NotFound): pods "api-server" not found'));
    const r = await h.call("kube_logs", { ...base, pod: "api-server" });
    expect(text(r)).toBe('kubectl_failed: Error from server (NotFound): pods "api-server" not found\nDid you mean: api-server-1?');
  });

  test("saveTo refuses a relative path and an existing file and writes atomically", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kube-"));
    expect(text(await h.call("kube_logs", { ...base, pod: "p", saveTo: "rel/out.log" }))).toBe("invalid_args: Pass an absolute path, not rel/out.log");
    const existing = join(dir, "old.log");
    writeFileSync(existing, "x");
    expect(text(await h.call("kube_logs", { ...base, pod: "p", saveTo: existing }))).toBe(`invalid_args: ${existing} already exists; pass a new path`);
    expect(calls).toHaveLength(0);

    answer = () => ok("a\nb\nc\n");
    const target = join(dir, "sub", "new.log");
    expect(text(await h.call("kube_logs", { ...base, pod: "p", tail: 50000, saveTo: target }))).toBe(`Saved 3 lines to ${target}`);
    expect(readFileSync(target, "utf8")).toBe("a\nb\nc\n");
    expect(existsSync(`${target}.kd-tmp`)).toBe(false);
    expect(calls[0]).toContain("--tail=50000");
  });
});
