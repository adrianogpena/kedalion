import { describe, expect, test } from "bun:test";
import { AppError } from "@kedalion/contract";
import { createProjectsRoutes, projectsRouteDefs } from "../src/projects-routes";
import type { Project, ProjectsStore } from "../src/stores";

function setup() {
  let list: Project[] = [{ id: "a", path: "/a", name: "A", position: 0 }];
  const find = (id: string) => {
    const p = list.find((x) => x.id === id);
    if (!p) throw new AppError("notfound", "recordNotFound", "Record not found.");
    return p;
  };
  const store: ProjectsStore = {
    list: async () => [...list],
    get: async (id) => find(id),
    create: async ({ name, path }) => {
      const p = { id: "b", name, path, position: list.length };
      list = [...list, p];
      return p;
    },
    update: async (id, input) => {
      const p = { ...find(id), ...input };
      list = list.map((x) => (x.id === id ? p : x));
      return p;
    },
    remove: async (id) => {
      find(id);
      list = list.filter((x) => x.id !== id);
    },
    reorder: async (ids) => (list = ids.map((id) => find(id))),
  };
  const published: { name: string; ids: string[] }[] = [];
  const routes = createProjectsRoutes(
    () => store,
    (name, data) => void published.push({ name, ids: (data as Project[]).map((p) => p.id) }),
  );
  const call = (id: string, input: unknown = {}) => routes.find((r) => r.def.id === id)!.handler(input, {} as never) as Promise<unknown>;
  return { call, published };
}

describe("projects routes", () => {
  test("ids match the contract", () => {
    expect(projectsRouteDefs.map((d) => d.id)).toEqual(["projects.list", "projects.create", "projects.update", "projects.delete", "projects.order"]);
  });

  test("list answers without publishing", async () => {
    const { call, published } = setup();
    expect(await call("projects.list")).toEqual({ projects: [{ id: "a", path: "/a", name: "A", position: 0 }] });
    expect(published).toEqual([]);
  });

  test("every change publishes the whole list", async () => {
    const { call, published } = setup();
    expect(await call("projects.create", { name: "B", path: "/b" })).toMatchObject({ id: "b" });
    expect(await call("projects.update", { id: "b", name: "Bee" })).toEqual({ id: "b", path: "/b", name: "Bee", position: 1 });
    expect(await call("projects.order", { ids: ["b", "a"] })).toMatchObject({ projects: [{ id: "b" }, { id: "a" }] });
    expect(await call("projects.delete", { id: "a" })).toEqual({ ok: true });
    expect(published).toEqual([
      { name: "projects", ids: ["a", "b"] },
      { name: "projects", ids: ["a", "b"] },
      { name: "projects", ids: ["b", "a"] },
      { name: "projects", ids: ["b"] },
    ]);
  });

  test("a store error passes through and publishes nothing", async () => {
    const { call, published } = setup();
    expect(call("projects.delete", { id: "x" })).rejects.toMatchObject({ code: "recordNotFound" });
    expect(published).toEqual([]);
  });
});
