import { undoStack } from "./undo-stack";
import type { AgentSessionView, PrepareReply } from "@kedalion/contract/agents";
import { ask, notify } from "../../../ui/src/core/services";
import { focusTerminalWhenReady } from "../panes/terminals";
import type { AgentsCtx } from "../ctx";
import { agentsActionsStrings as S } from "@kedalion/strings";
import {
  archiveMessage,
  deleteMessage,
  isBusy,
  isHanging,
  isUnseen,
  isWorking,
  nextPin,
  noTranscript,
  parseRowId,
  partitionArchive,
  stopMessage,
  type ActionMenuItem,
  type ActionResult,
  type RowTarget,
} from "./model";
import { pickChoice, promptText, type Choice } from "./prompt";

export const ERROR_KEY = "agents.action";
const NEW_FOLDER = "\u0000new";

export interface SessionActionDeps {
  promptText?: (title: string, value?: string) => Promise<string | null>;
  pickChoice?: (title: string, choices: Choice[], current?: number) => Promise<string | null>;
  clipboard?: (text: string) => Promise<void> | void;
}

export interface SessionActions {
  /** Context menu items valid for the rows `ids` (session ids, `project:<node>`, `folder:<id>`). */
  menuFor(ids: string[]): ActionMenuItem[];
  /** Runs `action` on `ids`; `arg` is the folder id of `moveToFolder` ("" = top level). */
  run(action: string, ids: string[], arg?: string): Promise<ActionResult>;
}

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : S.actionFailed);

const statusWord = (s: AgentSessionView): string => (s.status === "needs-you" ? "waiting" : s.status);

export function sessionActions(ctx: AgentsCtx, deps: SessionActionDeps = {}): SessionActions {
  const prompt = deps.promptText ?? promptText;
  const pick = deps.pickChoice ?? pickChoice;
  const clip = deps.clipboard ?? ((t: string) => navigator.clipboard?.writeText(t));
  const sessions = (): AgentSessionView[] => ctx.store.sessions.get();
  const byId = (id: string): AgentSessionView | undefined => sessions().find((s) => s.id === id);

  const refuse = (message: string): ActionResult => {
    notify.notice(message);
    return { ok: false, message };
  };
  const done = (message?: string): ActionResult => {
    if (message) notify.notice(message);
    return message ? { ok: true, message } : { ok: true };
  };
  const fail = (message: string): ActionResult => {
    notify.errorBar(ERROR_KEY, message);
    return { ok: false, message };
  };
  const silent = (): ActionResult => ({ ok: false });

  const dropFromSelection = (ids: readonly string[]): void => {
    const gone = new Set(ids);
    const cur = ctx.selection.get();
    if (cur.some((x) => gone.has(x))) ctx.selection.set(cur.filter((x) => !gone.has(x)));
  };

  const patchState = (s: AgentSessionView, over: Partial<{ pinned: AgentSessionView["pinned"]; name: string | null; archived: boolean }>) =>
    ctx.call("sessionState.patch", { id: s.id, pinned: s.pinned, name: s.name, archived: s.archived, ...over });

  const sessionOf = (ids: string[]): AgentSessionView | undefined => {
    const t = ids[0] === undefined ? undefined : parseRowId(ids[0]);
    return t?.kind === "session" ? byId(t.id) : undefined;
  };

  function afterPrepare(r: PrepareReply | { ok: false; error: string; message?: string; cwd?: string }): ActionResult {
    if (r.ok === true) {
      ctx.selection.set([r.sessionId]);
      ctx.open({ kind: "session", id: r.sessionId });
      void focusTerminalWhenReady(ctx, r.sessionId);
      return { ok: true, prepared: r };
    }
    const e = r as { error: string; message?: string; cwd?: string };
    if (e.error === "cwdMissing") return fail(S.folderMissing(e.cwd ?? ""));
    if (e.error === "claudeNotFound") return fail(e.message ?? S.claudeNotFound);
    return fail(e.message ?? S.startFailed);
  }

  async function launch(s: AgentSessionView): Promise<ActionResult> {
    return afterPrepare(await ctx.call("prepare", { account: s.account, sessionId: s.id }));
  }

  const blocked = (s: AgentSessionView): ActionResult | undefined => {
    if (s.external) return refuse(S.openElsewhere);
    if (isHanging(s)) return refuse(S.hangingFirst);
    return undefined;
  };

  async function start(s: AgentSessionView): Promise<ActionResult> {
    const b = blocked(s);
    if (b) return b;
    if (s.live) {
      ctx.selection.set([s.id]);
      ctx.open({ kind: "session", id: s.id });
      void focusTerminalWhenReady(ctx, s.id);
      return { ok: true };
    }
    return launch(s);
  }

  async function stop(s: AgentSessionView): Promise<ActionResult> {
    if (isHanging(s)) return silent();
    if (s.external) {
      const r = await ask.confirm({ title: S.stopTitle, message: S.stopExternal, ok: S.stop, danger: true });
      if (!r.ok) return silent();
    } else if (!s.live) return { ok: true };
    const r = await ctx.call("session.stop", { sessionId: s.id });
    if (r.ok !== true) {
      const e = r as { error?: string; message?: string };
      return e.error === "cancelled" ? silent() : fail(e.message ?? S.actionFailed);
    }
    if ("removed" in r && r.removed) {
      const f = ctx.focus.get();
      if (f?.kind === "session" && f.id === s.id) ctx.focus.set(null);
      dropFromSelection([s.id]);
    }
    return { ok: true };
  }

  async function restart(s: AgentSessionView): Promise<ActionResult> {
    const b = blocked(s);
    if (b) return b;
    return afterPrepare(await ctx.call("session.restart", { sessionId: s.id }));
  }

  async function closeHanging(s: AgentSessionView): Promise<ActionResult> {
    const r = await ctx.call("session.close", { sessionId: s.id });
    return r.ok === true ? done(S.closedHanging) : fail((r as { message?: string }).message ?? S.actionFailed);
  }

  async function takeOver(s: AgentSessionView): Promise<ActionResult> {
    if (!s.external) return silent();
    const calm = (s.status === "idle" || s.status === "done") && !s.shellOnly;
    if (!calm) {
      const r = await ask.confirm({ title: S.takeOverTitle, message: S.takeOver(statusWord(s)), ok: S.takeOverTitle, danger: true });
      if (!r.ok) return silent();
    }
    const t = await ctx.call("session.takeover", { sessionId: s.id });
    if (t.ok !== true) return fail(S.takeOverFailed);
    return launch({ ...s, external: false, live: false });
  }

  async function rename(s: AgentSessionView): Promise<ActionResult> {
    const text = await prompt(S.renameTitle, s.name ?? s.title ?? "");
    if (text === null) return silent();
    const name = text.trim() === "" ? null : text.trim();
    if (name === s.name) return { ok: true };
    const r = await patchState(s, { name });
    return r.ok === true ? { ok: true } : fail(S.actionFailed);
  }

  async function pin(s: AgentSessionView): Promise<ActionResult> {
    if (noTranscript(s)) return refuse(S.pinNothing);
    const r = await patchState(s, { pinned: nextPin(s.pinned) });
    return r.ok === true ? { ok: true } : fail(S.actionFailed);
  }

  async function archive(s: AgentSessionView): Promise<ActionResult> {
    if (s.archived) {
      const r = await patchState(s, { archived: false });
      return r.ok === true ? done(S.unarchived) : fail(S.actionFailed);
    }
    if (isWorking(s) || noTranscript(s)) return refuse(S.stillWorking);
    if (s.live && !s.external) {
      const st = await ctx.call("session.stop", { sessionId: s.id });
      if (st.ok !== true) return fail((st as { message?: string }).message ?? S.actionFailed);
    }
    const r = await patchState(s, { archived: true });
    if (r.ok !== true) return fail(S.actionFailed);
    dropFromSelection([s.id]);
    return done(S.archived);
  }

  const skipText = (error: string): string => (error === "running" ? S.stopFirst : error === "nothing" ? S.transcriptGone : S.actionFailed);

  async function del(s: AgentSessionView): Promise<ActionResult> {
    if (s.live || s.external) return refuse(S.stopFirst);
    if (noTranscript(s)) return refuse(S.transcriptGone);
    const r = await ctx.call("session.delete", { id: s.id });
    const skipped = r.skipped[0];
    if (skipped) return refuse(skipText(skipped.error));
    undoStack.push(r.deleted);
    dropFromSelection([s.id]);
    return done(S.movedToTrash);
  }

  async function mark(s: AgentSessionView, read: boolean): Promise<ActionResult> {
    if (isBusy(s) || isUnseen(s) === !read) return refuse(S.nothingToMark);
    await ctx.call(read ? "seen" : "unread", { sessionId: s.id });
    return { ok: true };
  }

  async function copyId(s: AgentSessionView): Promise<ActionResult> {
    await clip(s.id);
    return done(S.copiedId);
  }

  async function copyResponse(s: AgentSessionView): Promise<ActionResult> {
    const r = await ctx.call("lastResponse", { sessionId: s.id });
    const text = (r as { text?: string | null }).text;
    if (!text) return refuse(S.noResponse);
    await clip(text);
    return done(S.copiedResponse(text.length));
  }

  async function newSession(ids: string[]): Promise<ActionResult> {
    let target: RowTarget | undefined = ids[0] === undefined ? undefined : parseRowId(ids[0]);
    if (target?.kind !== "project") {
      const f = ctx.focus.get();
      if (f?.kind === "project") target = { kind: "project", node: f.key, key: f.key.split("\u0000")[0] ?? f.key };
      else {
        const s = target?.kind === "session" ? byId(target.id) : f?.kind === "session" ? byId(f.id) : undefined;
        if (s?.project) target = { kind: "project", node: s.project, key: s.project };
        else return refuse(S.selectProject);
      }
    }
    const project = target;
    if (project.kind !== "project") return refuse(S.selectProject);
    const list = await ctx.call("projects.list", {});
    const p = list.projects.find((x) => x.key === project.key);
    const account = project.account ?? (await ctx.call("accounts.list", {})).active;
    const r = await ctx.call("prepare", { account, ...(p ? { dir: p.path } : {}) });
    if (r.ok === true && r.warn) {
      const c = await ask.confirm({ title: S.softCapTitle, message: S.softCap(r.warn.live, r.warn.cap), ok: S.startAnyway });
      if (!c.ok) return silent();
    }
    const res = afterPrepare(r);
    if (res.ok && res.prepared) {
      const shown = ctx.store.tree.get()?.sessionOrder[project.key] ?? [];
      if (shown.length) await ctx.store.patchTree({ op: "freeze", node: project.key, ids: shown });
      await ctx.store.patchTree({ op: "newSession", project: project.node, id: res.prepared.sessionId });
      await ctx.store.patchTree({ op: "collapse", key: `project:${project.node}`, collapsed: false }).catch(() => undefined);
    }
    return res;
  }

  async function removeProject(t: Extract<RowTarget, { kind: "project" }>): Promise<ActionResult> {
    const list = await ctx.call("projects.list", {});
    const p = list.projects.find((x) => x.key === t.key);
    if (!p) return silent();
    if (sessions().some((s) => s.project === t.key && (s.live || s.external))) return refuse(S.stopFirstProject);
    const c = await ask.confirm({ title: S.removeProjectTitle, message: S.removeProject(p.name), ok: S.remove, danger: true });
    if (!c.ok) return silent();
    const r = await ctx.call("projects.remove", { path: p.path });
    return r.ok ? { ok: true } : fail(S.actionFailed);
  }

  async function tree(patch: Parameters<AgentsCtx["store"]["patchTree"]>[0]): Promise<ActionResult> {
    const r = await ctx.store.patchTree(patch);
    return r.ok || r.error === "noop" ? { ok: true } : fail(S.actionFailed);
  }

  /** Creates a folder from a prompt; `notice` shows the "created" hint. Returns the new folder id, or null. */
  async function createFolder(notice: boolean): Promise<string | null> {
    const text = await prompt(S.newFolderTitle, "");
    if (text === null || !text.trim()) return null;
    const before = new Set((ctx.store.tree.get()?.folders ?? []).map((f) => f.id));
    const r = await ctx.store.patchTree({ op: "folderCreate", name: text.trim() });
    if (!r.ok) return null;
    const made = r.tree?.folders.find((f) => !before.has(f.id));
    if (notice) notify.notice(S.folderCreated(made?.name ?? text.trim()));
    return made?.id ?? "";
  }

  async function moveProject(ids: string[]): Promise<ActionResult> {
    let node: string | undefined;
    const t = ids[0] === undefined ? undefined : parseRowId(ids[0]);
    if (t?.kind === "project") node = t.node;
    else {
      const f = ctx.focus.get();
      if (f?.kind === "project") node = f.key;
      else {
        const s = t?.kind === "session" ? byId(t.id) : f?.kind === "session" ? byId(f.id) : undefined;
        node = s?.project ?? undefined;
      }
    }
    if (!node) return refuse(S.selectToMove);
    const projectNode = node;
    const folders = ctx.store.tree.get()?.folders ?? [];
    const pkey = projectNode.split("\u0000")[0] ?? projectNode;
    const at = folders.findIndex((f) => f.items.includes(pkey));
    const choices: Choice[] = [{ value: "", label: S.moveTop }, ...folders.map((f) => ({ value: f.id, label: f.name })), { value: NEW_FOLDER, label: S.moveNewFolder }];
    const v = await pick(S.moveTitle, choices, at < 0 ? 0 : at + 1);
    if (v === null) return silent();
    let folder: string = v;
    if (v === NEW_FOLDER) {
      const id = await createFolder(false);
      if (!id) return silent();
      folder = id;
    }
    const res = await tree({ op: "moveToFolder", keys: [projectNode], ...(folder ? { folder } : {}) });
    if (!res.ok) return res;
    const name = folder ? (ctx.store.tree.get()?.folders.find((f) => f.id === folder)?.name ?? "") : "";
    return done(folder ? S.movedTo(name) : S.movedTop);
  }

  async function batchSessions(ids: string[]): Promise<AgentSessionView[]> {
    const seen = new Set<string>();
    const out: AgentSessionView[] = [];
    for (const id of ids) {
      const t = parseRowId(id);
      const s = t.kind === "session" ? byId(t.id) : undefined;
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        out.push(s);
      }
    }
    return out;
  }

  async function batchStop(list: AgentSessionView[]): Promise<ActionResult> {
    let n = 0;
    let k = 0;
    let firstError: string | undefined;
    for (const s of list) {
      if (s.external || !s.live) {
        k++;
        continue;
      }
      try {
        const r = await ctx.call("session.stop", { sessionId: s.id });
        if (r.ok === true) n++;
        else {
          k++;
          firstError ??= (r as { message?: string }).message ?? S.actionFailed;
        }
      } catch (e) {
        k++;
        firstError ??= errText(e);
      }
    }
    if (firstError) notify.errorBar(ERROR_KEY, firstError);
    return done(stopMessage(n, k));
  }

  async function batchArchive(list: AgentSessionView[]): Promise<ActionResult> {
    const unarchive = list.length > 0 && list.every((s) => s.archived);
    const plan = partitionArchive(list, unarchive);
    let n = 0;
    let k = plan.working;
    let firstError: string | undefined;
    for (const { s, stop: stopFirst } of plan.ok) {
      try {
        if (stopFirst) {
          const st = await ctx.call("session.stop", { sessionId: s.id });
          if (st.ok !== true) throw new Error((st as { message?: string }).message ?? S.actionFailed);
        }
        const r = await patchState(s, { archived: !unarchive });
        if (r.ok !== true) throw new Error(S.actionFailed);
        n++;
      } catch (e) {
        k++;
        firstError ??= errText(e);
      }
    }
    if (firstError) notify.errorBar(ERROR_KEY, firstError);
    return done(archiveMessage(n, k, unarchive));
  }

  async function batchDelete(list: AgentSessionView[]): Promise<ActionResult> {
    const eligible = list.filter((s) => !(isWorking(s) || s.live || s.external || noTranscript(s)));
    let k = list.length - eligible.length;
    let n = 0;
    if (eligible.length) {
      try {
        const r = await ctx.call("session.delete", { ids: eligible.map((s) => s.id) });
        n = r.deleted.length;
        undoStack.push(r.deleted);
        k += r.skipped.length;
      } catch (e) {
        notify.errorBar(ERROR_KEY, errText(e));
        k += eligible.length;
      }
    }
    return done(deleteMessage(n, k));
  }

  async function run(action: string, ids: string[], arg?: string): Promise<ActionResult> {
    notify.errorBar(ERROR_KEY, undefined);
    try {
      if (action === "batchStop" || action === "batchArchive" || action === "batchDelete") {
        const list = await batchSessions(ids);
        const res = await (action === "batchStop" ? batchStop(list) : action === "batchArchive" ? batchArchive(list) : batchDelete(list));
        ctx.selection.set([]);
        return res;
      }
      const target = ids[0] === undefined ? undefined : parseRowId(ids[0]);
      if (action === "newSession") return await newSession(ids);
      if (action === "newFolder") {
        return (await createFolder(true)) === null ? silent() : { ok: true };
      }
      if (action === "pickFolder") return await moveProject(ids);
      if (action === "removeProject") return target?.kind === "project" ? await removeProject(target) : refuse(S.selectProject);
      if (action === "moveToFolder") {
        if (target?.kind !== "project") return refuse(S.selectProject);
        const res = await tree({ op: "moveToFolder", keys: [target.node], ...(arg ? { folder: arg } : {}) });
        if (!res.ok) return res;
        const name = arg ? (ctx.store.tree.get()?.folders.find((f) => f.id === arg)?.name ?? "") : "";
        return done(arg ? S.movedTo(name) : S.movedTop);
      }
      if (action === "renameFolder" || action === "deleteFolder" || (action === "rename" && target?.kind === "folder")) {
        if (target?.kind !== "folder") return refuse(S.selectSession);
        if (action === "deleteFolder") return await tree({ op: "folderDelete", id: target.id });
        const name = ctx.store.tree.get()?.folders.find((f) => f.id === target.id)?.name ?? "";
        const text = await prompt(S.renameFolderTitle, name);
        return text === null || !text.trim() ? silent() : await tree({ op: "folderRename", id: target.id, name: text.trim() });
      }
      if (action === "interact" && !sessionOf(ids)) return refuse(S.selectToInteract);
      const s = sessionOf(ids);
      if (!s) return refuse(S.selectSession);
      switch (action) {
        case "start":
        case "interact":
          return await start(s);
        case "stop":
          return await stop(s);
        case "close":
          return await closeHanging(s);
        case "restart":
          return await restart(s);
        case "takeover":
          return await takeOver(s);
        case "rename":
          return await rename(s);
        case "pin":
          return await pin(s);
        case "archive":
          return await archive(s);
        case "delete":
          return await del(s);
        case "markUnread":
          return await mark(s, false);
        case "markRead":
          return await mark(s, true);
        case "copyId":
          return await copyId(s);
        case "copyResponse":
          return await copyResponse(s);
        default:
          return silent();
      }
    } catch (e) {
      return fail(errText(e));
    }
  }

  function menuFor(ids: string[]): ActionMenuItem[] {
    const item = (id: string, label: string, extra: Partial<ActionMenuItem> = {}, arg?: string): ActionMenuItem => ({
      id,
      label,
      run: () => void run(id, ids, arg),
      ...extra,
    });
    const first = ids[0] === undefined ? undefined : parseRowId(ids[0]);
    if (!first) return [];
    if (first.kind === "project") {
      const folders = ctx.store.tree.get()?.folders ?? [];
      return [
        item("newSession", S.menuNewSession),
        item("newFolder", S.menuNewFolder, { hint: "G" }),
        item("pickFolder", S.menuPickFolder, { hint: "Shift+M" }),
        ...folders.map((f) => item("moveToFolder", S.menuMoveTo(f.name), {}, f.id)),
        ...(folders.some((f) => f.items.includes(first.node.split("\u0000")[0] ?? first.node)) ? [item("moveToFolder", S.menuNoFolder, {}, "")] : []),
        item("removeProject", S.menuRemoveProject, { danger: true }),
      ];
    }
    if (first.kind === "folder") return [item("newFolder", S.menuNewFolder, { hint: "G" }), item("renameFolder", S.menuRenameFolder, { hint: "E" }), item("deleteFolder", S.menuDeleteFolder, { danger: true })];

    const list = ids.map((id) => byId(id)).filter((s): s is AgentSessionView => s !== undefined);
    if (list.length > 1) {
      const un = list.every((s) => s.archived);
      return [item("batchStop", S.batchStop), item("batchArchive", un ? S.batchUnarchive : S.batchArchive), item("batchDelete", S.batchDelete, { danger: true })];
    }
    const s = list[0];
    if (!s) return [];
    const out: ActionMenuItem[] = [];
    if (isHanging(s)) {
      out.push(item("close", S.menuClose, { danger: true }));
    } else if (s.external) {
      out.push(item("stop", S.menuStop, { hint: "X" }), item("takeover", S.menuTakeOver));
    } else if (s.live) {
      out.push(item("stop", S.menuStop, { hint: "X" }), item("restart", S.menuRestart, { hint: "Shift+R" }));
    } else {
      out.push(item("start", S.menuStart, { hint: "S" }));
    }
    out.push(item("rename", S.menuRename, { hint: "E" }));
    out.push(item("pin", s.pinned === null ? S.menuPin : s.pinned === "top" ? S.menuPinBottom : S.menuUnpin, { hint: "," }));
    out.push(item("archive", s.archived ? S.menuUnarchive : S.menuArchive, { hint: "Shift+A" }));
    if (!s.live && !s.external) out.push(item("delete", S.menuDelete, { danger: true, hint: "D" }));
    if (!isBusy(s)) out.push(isUnseen(s) ? item("markRead", S.menuMarkRead, { hint: "Shift+U" }) : item("markUnread", S.menuMarkUnread, { hint: "U" }));
    out.push(item("copyId", S.menuCopyId));
    out.push(item("copyResponse", S.menuCopyResponse, { hint: "C" }));
    return out;
  }

  return { menuFor, run };
}
