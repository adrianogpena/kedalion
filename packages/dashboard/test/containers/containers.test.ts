import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult } from "@kedalion/proc";
import { containerKinds, containerSources, createContainersSource } from "../../src/ext/g14";
import {
  containerTone,
  isContainerName,
  isDockerDown,
  isMachineDown,
  parseDocker,
  parseLogFiles,
  parsePinned,
  parsePodman,
  sortPinned,
} from "../../src/containers/model";
import { createTestSourceCtx } from "../../src/testing";

const podman = JSON.stringify([
  { Id: "abcdef1234567890", Names: ["web"], Image: "nginx", State: "running", Status: "Up 2 hours", Created: 1700000000, Ports: [{ host_port: 8080, container_port: 80 }, { host_port: 8080, container_port: 80 }] },
  { Id: "1234567890abcdef", Names: [], Image: "redis", State: "exited", Status: "Exited (0)", Created: 1700000100 },
]);

const docker = [
  '{"ID":"aaa111","Names":"db","Image":"postgres","State":"running","Status":"Up 1 hour","Ports":"0.0.0.0:5432->5432/tcp, :::5432->5432/tcp","CreatedAt":"2026-01-02 10:00:00 +0000 UTC"}',
  "",
  '{"ID":"bbb2223334445","Names":"api","Image":"api:1","State":"exited","Status":"Exited (1)","CreatedAt":"bad"}',
].join("\n");

describe("containers model", () => {
  test("parsePodman", () => {
    const list = parsePodman(podman);
    expect(list[0]).toEqual({ id: "abcdef1234567890", name: "web", ports: "8080:80", image: "nginx", state: "running", status: "Up 2 hours", created: 1700000000000 });
    expect(list[1]?.name).toBe("1234567890ab");
    expect(parsePodman("nope")).toEqual([]);
  });

  test("parseDocker", () => {
    const list = parseDocker(docker);
    expect(list.map((c) => c.name)).toEqual(["db", "api"]);
    expect(list[0]?.ports).toBe("5432:5432");
    expect(list[0]?.created).toBeGreaterThan(0);
    expect(list[1]?.created).toBe(0);
  });

  test("machine down patterns", () => {
    expect(isMachineDown("Cannot connect to Podman. Please verify")).toBe(true);
    expect(isMachineDown("unable to connect to Podman socket: x")).toBe(true);
    expect(isMachineDown("other")).toBe(false);
    expect(isDockerDown("Cannot connect to the Docker daemon at unix:///var/run/docker.sock")).toBe(true);
    expect(isDockerDown("error during connect: open //./pipe/docker_engine")).toBe(true);
    expect(isDockerDown("other")).toBe(false);
  });

  test("sortPinned", () => {
    const list = parsePodman(podman);
    const sorted = sortPinned(list, parsePinned("web\n\n"));
    expect(sorted[0]?.name).toBe("web");
    expect(sorted[0]?.pinned).toBe(true);
    expect(sortPinned(list, ["1234567890ab"])[0]?.name).toBe("1234567890ab");
    expect(sortPinned(list, []).map((c) => c.name)).toEqual(["1234567890ab", "web"]);
  });

  test("containerTone", () => {
    expect(containerTone({ state: "running", status: "Up 1 hour" })).toBe("ok");
    expect(containerTone({ state: "running", status: "Up 1 hour (unhealthy)" })).toBe("danger");
    expect(containerTone({ state: "running", status: "Up 1 second (health: starting)" })).toBe("warn");
    expect(containerTone({ state: "paused", status: "Up (Paused)" })).toBe("warn");
    expect(containerTone({ state: "exited", status: "Exited (0) 1 hour ago" })).toBe("neutral");
    expect(containerTone({ state: "exited", status: "Exited (137) 1 hour ago" })).toBe("danger");
  });

  test("isContainerName and logFiles", () => {
    expect(isContainerName("web_1.db-x")).toBe(true);
    expect(isContainerName("-rf")).toBe(false);
    expect(isContainerName("a b")).toBe(false);
    expect(parseLogFiles("web=/var/log/a.log\n-x=/a\nnoequals\n=p")).toEqual({ web: "/var/log/a.log" });
  });
});

const ok = (stdout: string, over: Partial<RunResult> = {}): RunResult => ({ code: 0, stdout, stderr: "", timedOut: false, capped: false, aborted: false, ...over });

const config = (over = {}) => ({ engine: "podman", pinned: "", showStopped: true, logFiles: "", notify: true, ...over });

describe("containers source", () => {
  test("kind and source shape", () => {
    const [s] = containerSources();
    expect(s).toMatchObject({ id: "containers", ttl: 30000, minIntervalMs: 30000, notifies: true });
    expect(s?.unchangedBackoff).toBeUndefined();
    expect(containerKinds()[0]).toMatchObject({ id: "containers", size: { w: 10, h: 10, minW: 2, minH: 4 }, pauseOffscreen: false, source: "containers" });
  });

  test("lists with the engine's command, sorted with pinned first and toned", async () => {
    const calls: string[][] = [];
    const ctx = createTestSourceCtx({
      run: async (cmd, args) => {
        calls.push([cmd, ...(args ?? [])]);
        return ok(podman);
      },
    });
    const data = await createContainersSource().fetch!(config({ pinned: "web" }), ctx);
    expect(calls[0]).toEqual(["podman", "ps", "-a", "--format", "json"]);
    expect(data.machineDown).toBe(false);
    expect(data.containers.map((c) => [c.name, c.pinned, c.tone])).toEqual([
      ["web", true, "ok"],
      ["1234567890ab", false, "neutral"],
    ]);
    const d = await createContainersSource().fetch!(config({ engine: "docker" }), createTestSourceCtx({ run: async (cmd, args) => (calls.push([cmd, ...(args ?? [])]), ok(docker)) }));
    expect(calls[1]).toEqual(["docker", "ps", "-a", "--format", "{{json .}}"]);
    expect(d.containers).toHaveLength(2);
  });

  test("machine down for both engines; other failure is upstream", async () => {
    const podmanDown = createTestSourceCtx({ run: async () => ok("", { code: 125, stderr: "Cannot connect to Podman socket" }) });
    expect(await createContainersSource().fetch!(config(), podmanDown)).toEqual({ machineDown: true, engine: "podman", containers: [] });
    const dockerDown = createTestSourceCtx({ run: async () => ok("", { code: 1, stderr: "error during connect: x" }) });
    expect(await createContainersSource().fetch!(config({ engine: "docker" }), dockerDown)).toEqual({ machineDown: true, engine: "docker", containers: [] });
    const other = createTestSourceCtx({ run: async () => ok("", { code: 1, stderr: "boom" }) });
    await expect(createContainersSource().fetch!(config(), other)).rejects.toMatchObject({ code: "source-upstream", message: "podman failed.", detail: "boom" });
    const wrongEngine = createTestSourceCtx({ run: async () => ok("", { code: 125, stderr: "Cannot connect to Podman socket" }) });
    await expect(createContainersSource().fetch!(config({ engine: "docker" }), wrongEngine)).rejects.toMatchObject({ message: "docker failed." });
  });

  test("a missing engine binary is tool-missing; invalid output is an empty list", async () => {
    const missing = createTestSourceCtx({
      run: async () => {
        throw new Error("spawn ENOENT");
      },
    });
    await expect(createContainersSource().fetch!(config(), missing)).rejects.toMatchObject({ code: "source-tool-missing" });
    const junk = await createContainersSource().fetch!(config(), createTestSourceCtx({ run: async () => ok("not json") }));
    expect(junk.containers).toEqual([]);
  });

  test("toasts: baseline silent, then unhealthy, recovered, and a new container only when down", async () => {
    let out = podman;
    const ctx = createTestSourceCtx({ run: async () => ok(out) });
    const src = createContainersSource();
    await src.fetch!(config(), ctx);
    expect(ctx.toasts).toEqual([]);
    out = JSON.stringify([
      { Id: "abcdef1234567890", Names: ["web"], Image: "nginx", State: "running", Status: "Up 2 hours (unhealthy)", Created: 1 },
      { Id: "1234567890abcdef", Names: [], Image: "redis", State: "exited", Status: "Exited (0)", Created: 1 },
      { Id: "c3", Names: ["fresh-up"], Image: "x", State: "running", Status: "Up 1 second", Created: 1 },
      { Id: "c4", Names: ["fresh-down"], Image: "x", State: "exited", Status: "Exited (1)", Created: 1 },
    ]);
    await src.fetch!(config(), ctx);
    const body = ctx.toasts.map((t) => t.body).join("\n");
    expect(ctx.toasts[0]?.title).toBe("Containers");
    expect(body).toContain("web is unhealthy");
    expect(body).toContain("fresh-down is exited");
    expect(body).not.toContain("fresh-up");
    out = podman;
    ctx.toasts.length = 0;
    await src.fetch!(config(), ctx);
    expect(ctx.toasts.map((t) => t.body).join("\n")).toContain("web recovered");
  });

  test("no toast while the machine is down", async () => {
    const ctx = createTestSourceCtx({ run: async () => ok("", { code: 1, stderr: "cannot connect to podman" }) });
    await createContainersSource().fetch!(config(), ctx);
    expect(ctx.toasts).toEqual([]);
  });

  test("start, stop, restart, logs and machine-start", async () => {
    const calls: { argv: string[]; timeout?: number }[] = [];
    const ctx = createTestSourceCtx({
      run: async (cmd, args, opts) => {
        calls.push({ argv: [cmd, ...(args ?? [])], timeout: opts?.timeout });
        return args?.[0] === "logs" ? ok("l1\n\nl2\n", { stderr: "e1\n" }) : ok("");
      },
    });
    const a = createContainersSource().actions!;
    await a.start!({ name: "web" }, config(), ctx);
    await a.stop!({ name: "web" }, config({ engine: "docker" }), ctx);
    await a.restart!({ name: "web" }, config(), ctx);
    expect(calls.map((c) => c.argv.join(" "))).toEqual(["podman start web", "docker stop web", "podman restart web"]);
    expect(calls[0]?.timeout).toBe(60_000);
    expect(await a.logs!({ name: "web" }, config(), ctx)).toEqual({ lines: ["l1", "l2", "e1"] });
    expect(calls[3]?.argv).toEqual(["podman", "logs", "--tail", "500", "web"]);
    await a["machine-start"]!(null, config(), ctx);
    expect(calls[4]).toEqual({ argv: ["podman", "machine", "start"], timeout: 120_000 });
    await expect(a["machine-start"]!(null, config({ engine: "docker" }), ctx)).rejects.toMatchObject({ message: "Only Podman has a machine." });
    await expect(a.start!({ name: "-rf" }, config(), ctx)).rejects.toMatchObject({ message: "Invalid container name." });
  });

  test("a failed verb reports its message and stderr", async () => {
    const ctx = createTestSourceCtx({ run: async () => ok("", { code: 1, stderr: "no such container\n" }) });
    await expect(createContainersSource().actions!.stop!({ name: "web" }, config(), ctx)).rejects.toMatchObject({ message: "podman stop failed.", detail: "no such container" });
  });
});

describe("file-logs", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), "ctr-"));
    dirs.push(d);
    return d;
  };

  test("reads the last lines of a listed file only", async () => {
    const dir = tmp();
    const file = join(dir, "a.log");
    const unlisted = join(dir, "b.log");
    writeFileSync(file, "one\n\ntwo\nthree\n");
    writeFileSync(unlisted, "secret\n");
    const cfg = config({ logFiles: `web=${file}` });
    const a = createContainersSource().actions!;
    const ctx = createTestSourceCtx();
    expect(await a["file-logs"]!({ path: file }, cfg, ctx)).toEqual({ lines: ["one", "two", "three"] });
    await expect(a["file-logs"]!({ path: unlisted }, cfg, ctx)).rejects.toMatchObject({ code: "source-upstream" });
    await expect(a["file-logs"]!({ path: unlisted }, config(), ctx)).rejects.toBeDefined();
  });

  test("drops the first partial line of a long file and keeps 500 lines", async () => {
    const dir = tmp();
    const file = join(dir, "big.log");
    const big = Array.from({ length: 60000 }, (_, i) => `line-${i}`).join("\n") + "\n";
    writeFileSync(file, big);
    const r = (await createContainersSource().actions!["file-logs"]!({ path: file }, config({ logFiles: `web=${file}` }), createTestSourceCtx())) as { lines: string[] };
    expect(r.lines).toHaveLength(500);
    expect(r.lines.at(-1)).toBe("line-59999");
  });

  test("path rules and a missing file", async () => {
    const a = createContainersSource().actions!;
    const ctx = createTestSourceCtx();
    for (const path of ["relative.log", "", 5, "a\0b"]) {
      await expect(a["file-logs"]!({ path }, config({ logFiles: "web=relative.log" }), ctx)).rejects.toMatchObject({ message: "Enter an absolute file path." });
    }
    const missing = join(tmp(), "nope.log");
    await expect(a["file-logs"]!({ path: missing }, config({ logFiles: `web=${missing}` }), ctx)).rejects.toMatchObject({ message: "File not found." });
  });
});
