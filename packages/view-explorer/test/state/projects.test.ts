import { describe, expect, test } from "bun:test";
import type { Project } from "@kedalion/contract/explorer";
import type { ExplorerCall } from "../../src/api";
import { createProjects } from "../../src/state/projects";

const project = (id: string, path: string, position = 0): Project => ({ id, path, name: id, position });

function setup(first: Project[] = []) {
  const calls: [string, unknown][] = [];
  let topic: ((data: unknown) => void) | undefined;
  let reply!: (projects: Project[]) => void;
  const listed = new Promise<{ projects: Project[] }>((resolve) => {
    reply = (projects) => resolve({ projects });
  });
  const call = (async (name: string, input: unknown) => {
    calls.push([name, input]);
    if (name === "projects.list") return listed;
    return name === "projects.delete" ? { ok: true } : project("new", "/n");
  }) as unknown as ExplorerCall;
  const projects = createProjects({
    call,
    onTopic: (_name, fn) => {
      topic = fn;
      return () => (topic = undefined);
    },
  });
  const answer = async (list = first) => {
    reply(list);
    await listed;
    await Promise.resolve();
  };
  return { projects, calls, answer, publish: (data: unknown) => topic?.(data), subscribed: () => !!topic };
}

describe("createProjects", () => {
  test("loads through projects.list, then the topic replaces the list", async () => {
    const t = setup([project("a", "/a")]);
    expect(t.projects.loaded.get()).toBe(false);
    await t.answer();
    expect(t.projects.loaded.get()).toBe(true);
    expect(t.projects.get("a")?.path).toBe("/a");
    t.publish([project("b", "/b")]);
    expect(t.projects.list.get().map((p) => p.id)).toEqual(["b"]);
    expect(t.projects.get("a")).toBeUndefined();
  });

  test("an older reply never wins over a topic message", async () => {
    const t = setup();
    t.publish([project("b", "/b")]);
    await t.answer([project("a", "/a")]);
    expect(t.projects.list.get().map((p) => p.id)).toEqual(["b"]);
  });

  test("dispose unsubscribes and ignores the late reply", async () => {
    const t = setup();
    t.projects.dispose();
    await t.answer([project("a", "/a")]);
    expect(t.subscribed()).toBe(false);
    expect(t.projects.list.get()).toEqual([]);
  });

  test("locate takes the longest root and whole segments", () => {
    const t = setup();
    t.publish([project("outer", "/home/me/code"), project("inner", "/home/me/code/app")]);
    expect(t.projects.locate("/home/me/code/app/src/x.ts")).toEqual({ project: "inner", path: "src/x.ts" });
    expect(t.projects.locate("/home/me/code/apps/x.ts")).toEqual({ project: "outer", path: "apps/x.ts" });
    expect(t.projects.locate("/home/me/code/")).toEqual({ project: "outer", path: "" });
    expect(t.projects.locate("/home/me/codex/x")).toBeUndefined();
    expect(t.projects.locate("/home/me/Code/x")).toBeUndefined();
    expect(t.projects.locate("/home/me/code\\x")).toBeUndefined();
  });

  test("locate on Windows paths ignores case and the slash kind", () => {
    const t = setup();
    t.publish([project("w", "C:\\Work\\App"), project("drive", "D:\\"), project("unc", "\\\\host\\share")]);
    expect(t.projects.locate("c:/work/app/Src\\Main.ts")).toEqual({ project: "w", path: "Src/Main.ts" });
    expect(t.projects.locate("d:\\a.txt")).toEqual({ project: "drive", path: "a.txt" });
    expect(t.projects.locate("//HOST/share/f")).toEqual({ project: "unc", path: "f" });
    expect(t.projects.locate("C:\\Work\\Apple\\x")).toBeUndefined();
  });

  test("create, update and remove call their routes", async () => {
    const t = setup();
    await t.projects.create("n", "/n");
    await t.projects.update("new", { name: "m" });
    await t.projects.remove("new");
    expect(t.calls.slice(1)).toEqual([
      ["projects.create", { name: "n", path: "/n" }],
      ["projects.update", { id: "new", name: "m" }],
      ["projects.delete", { id: "new" }],
    ]);
  });
});
