import { ask, notify } from "../../../ui/src/core/services";
import { PROJECTS_CHANGED } from "../actions/model";
import type { AgentsCtx } from "../ctx";
import { agentsPanesStrings as S } from "@kedalion/strings";

/** Adds the project at `path` to the Agents list; reports a failure on the error bar. */
export async function addProjectAt(ctx: AgentsCtx, path: string): Promise<boolean> {
  try {
    const r = await ctx.call("projects.add", { path });
    if (!("error" in r && r.error)) {
      notify.errorBar("agents.tree", undefined);
      window.dispatchEvent(new Event(PROJECTS_CHANGED));
      return true;
    }
  } catch {
    // the same message
  }
  notify.errorBar("agents.tree", S.addProjectFailed);
  return false;
}

/** Asks for a project folder, then adds it (the `P` key and the `+` button of the Sessions card). */
export async function pickAndAddProject(ctx: AgentsCtx): Promise<void> {
  const path = await ask.file({ mode: "folder", title: S.addProjectTitle, nameLabel: S.projectNameOptional });
  if (path) await addProjectAt(ctx, path);
}
