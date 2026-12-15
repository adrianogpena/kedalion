import { registerCommand } from "../../../ui/src/core/registry";
import { notify } from "../../../ui/src/core/services";
import type { KeyCommand } from "../../../ui/src/keys/bindings";
import type { AgentsCtx } from "../ctx";
import { agentsActionsStrings as S } from "@kedalion/strings";
import { go } from "../../../ui/src/core/router";
import { pickAndAddProject } from "../tree/add-project";
import { pickChoice } from "./prompt";
import { sessionActions } from "./session";

/** The data-focus-scope the sidebar list must carry for the single-letter keys to fire. */
export const LIST_FOCUS = "agents-list";

/** Focused row ids: the selected session, else the project or folder row; empty when nothing is selected. */
function focusedIds(ctx: AgentsCtx): string[] {
  const f = ctx.focus.get();
  if (f?.kind === "session") return [f.id];
  if (f?.kind === "project") return [`project:${f.key}`];
  if (f?.kind === "folder") return [`folder:${f.id}`];
  return [];
}

/** Registers the action keys and palette commands of the agents view. Returns the cleanup. */
export function registerActionCommands(ctx: AgentsCtx): () => void {
  const actions = sessionActions(ctx);
  const off: Array<() => void> = [];
  const add = (id: string, title: string, action: string, keys: string[] = []): void => {
    const def: KeyCommand = {
      id: `agents.${id}`,
      title,
      scope: "agents",
      keys,
      ...(keys.length ? { focus: LIST_FOCUS } : {}),
      run: () => {
        const ids = focusedIds(ctx);
        if (!ids.length) {
          notify.notice(action === "interact" ? S.selectToInteract : action === "newSession" ? S.selectProject : S.selectSession);
          return;
        }
        return actions.run(action, ids);
      },
    };
    off.push(registerCommand(def));
  };
  add("start", S.cmdStart, "start", ["S"]);
  add("stop", S.cmdStop, "stop", ["X"]);
  add("restart", S.cmdRestart, "restart", ["Shift+R"]);
  add("rename", S.cmdRename, "rename", ["E", "F2"]);
  add("pin", S.cmdPin, "pin", [","]);
  add("archive", S.cmdArchive, "archive", ["Shift+A"]);
  add("delete", S.cmdDelete, "delete", ["D"]);
  add("markUnread", S.cmdMarkUnread, "markUnread", ["U"]);
  add("markRead", S.cmdMarkRead, "markRead", ["Shift+U"]);
  add("copyResponse", S.cmdCopyResponse, "copyResponse", ["C"]);
  add("copyId", S.cmdCopyId, "copyId");
  add("newSession", S.cmdNewSession, "newSession", ["N"]);

  const MANAGE = "\u0000manage";
  const pickAccount = async (): Promise<void> => {
    try {
      const { accounts, active } = await ctx.call("accounts.list", {});
      const choices = accounts.map((a) => ({
        value: a.dir,
        label: [a.id === active ? "\u2713" : "\u2003", a.email ?? a.label, a.email ? null : S.notLoggedIn, a.isDefault ? S.defaultAccount : null].filter(Boolean).join(" "),
      }));
      choices.push({ value: MANAGE, label: S.manageAccounts });
      const chosen = await pickChoice(S.pickAccount, choices, Math.max(0, accounts.findIndex((a) => a.id === active)));
      if (chosen === null) return;
      if (chosen === MANAGE) return go("settings", { page: "agents.accounts" });
      const a = accounts.find((x) => x.dir === chosen);
      if (!a || a.id === active) return;
      const r = await ctx.call("accounts.setActive", { dir: a.dir });
      if (r.ok) notify.notice(S.newSessionsAs(a.email ?? a.label));
      else notify.errorBar("agents.accountPicker", S.accountFailed);
    } catch {
      notify.errorBar("agents.accountPicker", S.accountFailed);
    }
  };
  off.push(
    registerCommand({
      id: "agents.accountPicker",
      title: S.cmdAccountPicker,
      scope: "agents",
      keys: ["F4"],
      run: () => pickAccount(),
    } satisfies KeyCommand),
  );

  const newFolder: KeyCommand = {
    id: "agents.newFolder",
    title: S.cmdNewFolder,
    scope: "agents",
    keys: ["G"],
    focus: LIST_FOCUS,
    run: () => actions.run("newFolder", []),
  };
  off.push(registerCommand(newFolder));
  const addProject: KeyCommand = {
    id: "agents.addProject",
    title: S.cmdAddProject,
    scope: "agents",
    keys: ["P"],
    focus: LIST_FOCUS,
    run: () => pickAndAddProject(ctx),
  };
  off.push(registerCommand(addProject));
  const moveToFolder: KeyCommand = {
    id: "agents.moveToFolder",
    title: S.cmdMoveToFolder,
    scope: "agents",
    keys: ["Shift+M"],
    focus: LIST_FOCUS,
    run: () => actions.run("pickFolder", focusedIds(ctx)),
  };
  off.push(
    registerCommand(moveToFolder),
  );
  off.push(
    registerCommand({
      id: "agents.trash",
      title: S.cmdTrash,
      scope: "agents",
      keys: ["Shift+Z"],
      run: () => ctx.open({ kind: "trash" }),
    } satisfies KeyCommand),
  );
  const batch = (id: string, title: string, action: string): void => {
    off.push(
      registerCommand({
        id: `agents.${id}`,
        title,
        scope: "agents",
        run: () => {
          const ids = ctx.selection.get();
          if (!ids.length) return;
          return actions.run(action, ids);
        },
      }),
    );
  };
  batch("batchStop", S.cmdBatchStop, "batchStop");
  batch("batchArchive", S.cmdBatchArchive, "batchArchive");
  batch("batchDelete", S.cmdBatchDelete, "batchDelete");

  return () => {
    for (const u of off) u();
  };
}
