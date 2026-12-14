// The routes of the one project list (app.md "Record stores", explorer.md "Projects and roots").
import { route } from "@kedalion/contract";
import { z } from "../../contract/node_modules/zod";
import type { RouteImpl } from "./http";
import type { ProjectsStore } from "./stores";

const project = z.strictObject({ id: z.string(), path: z.string(), name: z.string(), position: z.number() });
const projectList = z.strictObject({ projects: z.array(project) });

export const projectsListRoute = route({ id: "projects.list", input: z.strictObject({}), output: projectList });
export const projectsCreateRoute = route({ id: "projects.create", input: z.strictObject({ name: z.string(), path: z.string() }), output: project });
export const projectsUpdateRoute = route({
  id: "projects.update",
  input: z.strictObject({ id: z.string(), name: z.string().optional(), path: z.string().optional() }),
  output: project,
});
export const projectsDeleteRoute = route({ id: "projects.delete", input: z.strictObject({ id: z.string() }), output: z.strictObject({ ok: z.literal(true) }) });
export const projectsOrderRoute = route({ id: "projects.order", input: z.strictObject({ ids: z.array(z.string()) }), output: projectList });

export const projectsRouteDefs = [projectsListRoute, projectsCreateRoute, projectsUpdateRoute, projectsDeleteRoute, projectsOrderRoute] as const;

/** `publish` gets the whole list on the topic `projects` after every change. Store errors pass through. */
export function createProjectsRoutes(store: () => ProjectsStore, publish: (name: string, data: unknown) => void): RouteImpl[] {
  const changed = async <T>(result: T): Promise<T> => {
    publish("projects", await store().list());
    return result;
  };
  return [
    { def: projectsListRoute, handler: async () => ({ projects: await store().list() }) },
    { def: projectsCreateRoute, handler: async (i: { name: string; path: string }) => changed(await store().create(i)) },
    {
      def: projectsUpdateRoute,
      handler: async ({ id, ...input }: { id: string; name?: string; path?: string }) => changed(await store().update(id, input)),
    },
    {
      def: projectsDeleteRoute,
      handler: async (i: { id: string }) => {
        await store().remove(i.id);
        return changed({ ok: true as const });
      },
    },
    { def: projectsOrderRoute, handler: async (i: { ids: string[] }) => changed({ projects: await store().reorder(i.ids) }) },
  ];
}
