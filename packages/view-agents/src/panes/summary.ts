import type { AgentSessionView } from "@kedalion/contract/agents";
import type { AgentsCtx } from "../ctx";
import { agentsPanesStrings as S } from "@kedalion/strings";
import { setting } from "../../../ui/src/core/config";
import type { StatusKey } from "../tree/model";
import { statusMark } from "../tree/mount";
import { badge, emptyState, h } from "./dom";
import { baseName, folderMembers, gitText, projectKeyOf, relTime, sessionsOfProject, statusLabel } from "./model";
import type { Pane } from "./types";

const BEST = ["error", "exited", "needs-you", "running", "starting", "done", "idle", "stopped"];

type Names = Map<string, { name: string; path: string }>;

function loadNames(ctx: AgentsCtx, then: (n: Names) => void): () => void {
  let alive = true;
  void ctx
    .call("projects.list", {})
    .then((r) => {
      if (!alive) return;
      then(new Map(r.projects.map((p) => [p.key, { name: p.name, path: p.path }])));
    })
    .catch(() => {});
  return () => {
    alive = false;
  };
}

function sessionLine(ctx: AgentsCtx, s: AgentSessionView): HTMLElement {
  const li = h("li");
  const b = h("button", "ag-sline", { type: "button", "data-sel": s.id });
  const key: StatusKey = s.status === "needs-you" ? "waiting" : (s.status as StatusKey);
  b.append(statusMark(key, statusLabel(s)), h("span", "nc-trunc", undefined, s.displayName), h("small", undefined, undefined, relTime(s.updatedAt)));
  b.addEventListener("click", () => ctx.open({ kind: "session", id: s.id }));
  li.append(b);
  return li;
}

/** Project pane: its sessions and New session. `key` is a tree node key. */
export function mountProject(el: HTMLElement, ctx: AgentsCtx, key: string): Pane {
  let names: Names = new Map();
  const stop = loadNames(ctx, (n) => {
    names = n;
    paint();
  });
  const paint = (): void => {
    el.replaceChildren();
    const k = projectKeyOf(key);
    const info = names.get(k);
    const all = sessionsOfProject(ctx.store.sessions.get(), key);
    const list = all.slice(0, Math.max(1, setting<number | undefined>("agents.maxSessionsPerProject") ?? 5));
    const sec = h("section", "ag-summary");
    const head = h("header", "ag-sumhead");
    const title = h("div");
    title.append(h("h2", undefined, undefined, info?.name ?? baseName(k)), h("p", "ag-path", undefined, info?.path ?? k));
    head.append(title);
    const git = setting<boolean | undefined>("agents.gitStatus") === false ? null : gitText(ctx.store.git.get()[info?.path ?? k]);
    if (git) head.append(badge(git, "quiet", null, S.gitTitle));
    const best = BEST.find((st) => all.some((x) => x.status === st));
    const meta = h("div", "ag-meta");
    meta.append(h("span", undefined, undefined, best ? (S.status[best] ?? best) : S.status.idle ?? ""), h("span", undefined, undefined, S.nSessions(all.length)));
    sec.append(head, meta, h("h3", "nc-label", undefined, S.sessions));
    if (list.length) {
      const ul = h("ul", "ag-slist");
      for (const s of list) ul.append(sessionLine(ctx, s));
      sec.append(ul);
    } else sec.append(h("p", "ag-line", undefined, S.noSessions));
    el.append(sec);
  };
  paint();
  return {
    update: paint,
    destroy() {
      stop();
      el.replaceChildren();
    },
  };
}

/** Folder pane: its projects with session counts. */
export function mountFolder(el: HTMLElement, ctx: AgentsCtx, id: string): Pane {
  let names: Names = new Map();
  const stop = loadNames(ctx, (n) => {
    names = n;
    paint();
  });
  const paint = (): void => {
    el.replaceChildren();
    const folder = folderMembers(ctx.store.tree.get(), id);
    if (!folder) {
      el.append(emptyState(S.missingTitle, S.missingText));
      return;
    }
    const sec = h("section", "ag-summary");
    const head = h("header", "ag-sumhead");
    const title = h("div");
    title.append(h("h2", undefined, undefined, folder.name), h("p", "ag-path", undefined, S.nProjects(folder.items.length)));
    head.append(title);
    sec.append(head);
    if (folder.items.length) {
      const ul = h("ul", "ag-slist");
      for (const node of folder.items) {
        const k = projectKeyOf(node);
        const n = sessionsOfProject(ctx.store.sessions.get(), node).length;
        const li = h("li");
        const b = h("button", "ag-sline", { type: "button", "data-selp": node });
        b.append(h("span", "nc-trunc", undefined, names.get(k)?.name ?? baseName(k)), h("small", undefined, undefined, S.nSessions(n)));
        b.addEventListener("click", () => ctx.open({ kind: "project", key: node }));
        li.append(b);
        ul.append(li);
      }
      sec.append(ul);
    } else sec.append(h("p", "ag-line", undefined, S.folderEmpty));
    el.append(sec);
  };
  paint();
  return {
    update: paint,
    destroy() {
      stop();
      el.replaceChildren();
    },
  };
}
