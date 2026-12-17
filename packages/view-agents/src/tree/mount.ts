import "../css/tree.css";
import type { AgentAccount, AgentsTreePatch } from "@kedalion/contract/agents";
import { treeView } from "@kedalion/nocturne/tree-view.js";
import { setting } from "../../../ui/src/core/config";
import { go } from "../../../ui/src/core/router";
import { ask, notify } from "../../../ui/src/core/services";
import { effect, signal, type Signal } from "../../../ui/src/core/signal";
import { noAccounts, PROJECTS_CHANGED } from "../actions/model";
import type { AgentsCtx } from "../ctx";
import { agentsPanesStrings as P, agentsTreeStrings as S } from "@kedalion/strings";
import { stateFor } from "../sidebar/state";
import { addProjectAt } from "./add-project";
import { buildRows, dropPatches, statusKey, statusLabel, statusTip, type StatusKey, type TreeProject, type TreeRow, type TreeSessionRow } from "./model";

export interface TreeOptions {
  /** Context menu on a row. `ids`: the checked session ids when the row is one of them, else the row's own id: a session id, `project:<node key>` or `folder:<id>`. */
  rowMenu?(ids: string[], at: { x: number; y: number }): void;
  /** Double click on a session row. */
  openSession?(id: string): void;
  /** The hover `+` button of a project row. */
  newSession?(projectKey: string): void;
  /** The project list; loaded with `projects.list` when absent. */
  projects?: Signal<readonly TreeProject[]>;
  /** A search or filter result: only these ids are listed (no cap), `snippets` shows under a row. Null = no filter. */
  filter?: Signal<{ ids: ReadonlySet<string>; snippets?: ReadonlyMap<string, string> } | null>;
}

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};

const icon = (name: string): HTMLElement => {
  const wrap = document.createElement("span");
  wrap.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  return wrap.firstElementChild as HTMLElement;
};

const EXIT_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3H3.5v10H6M9 5.5L11.5 8 9 10.5M11.5 8H6"/></svg>';

const TONE: Record<StatusKey, string> = {
  running: "work",
  agents: "work",
  shell: "info",
  waiting: "warn",
  idle: "idle",
  stopped: "stop",
  done: "ok",
  starting: "info",
  error: "crit",
  exited: "crit",
};

/** A status mark in a 16px slot: today's default icon per display state, a plain dot for done, starting, error and exited. */
export function statusMark(key: StatusKey, label: string): HTMLElement {
  const s = mk("span", `si-s si-c-${TONE[key]}`, { role: "img", "aria-label": label, "data-status": key });
  if (key === "running") s.append(mk("i", "si-d"), mk("i", "si-arc"));
  else if (key === "agents") s.append(mk("i", "si-o3"), mk("i", "si-d"));
  else if (key === "shell") s.append(mk("i", "si-glyph", {}, ">_"));
  else if (key === "waiting") s.append(mk("i", "si-dia si-ping"));
  else if (key === "idle") s.append(mk("i", "si-ring"));
  else if (key === "stopped") s.append(mk("i", "si-d si-tiny"));
  else if (key === "error") {
    const t = mk("i", "si-tm");
    t.append(icon("x"));
    s.append(t);
  }
  else if (key === "exited") {
    const t = mk("i", "si-tm");
    t.innerHTML = EXIT_SVG;
    s.append(t);
  }
  else s.append(mk("i", "si-d"));
  return s;
}

const fillTip = (text: string, vars: Record<string, string | number>): string => text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));

export function mountTree(el: HTMLElement, ctx: AgentsCtx, opts: TreeOptions = {}): () => void {
  const box = mk("div", "nc-tree ag-tree", { role: "tree", "aria-label": S.treeLabel, tabindex: "-1" });
  el.append(box);

  const projects = opts.projects ?? signal<readonly TreeProject[]>([]);
  const accounts = signal<readonly AgentAccount[]>([]);
  const loaded = signal(false);
  const accountsLoaded = signal(false);
  const suggestions = signal<readonly { path: string; name: string }[]>([]);
  let alive = true;
  let rows: TreeRow[] = [];
  let viaClick = false;
  let modCtrl = false;
  let dragKey: string | null = null;

  const load = (): void => {
    if (!opts.projects) {
      ctx.call("projects.list", {}).then(
        (r) => {
          if (!alive) return;
          projects.set(r.projects);
          loaded.set(true);
        },
        () => {},
      );
    } else loaded.set(true);
    ctx.call("projects.suggestions", {}).then(
      (r) => {
        if (alive) suggestions.set(r.suggestions);
      },
      () => {},
    );
    ctx.call("accounts.list", {}).then(
      (r) => {
        if (!alive) return;
        accounts.set(r.accounts);
        accountsLoaded.set(true);
      },
      () => {},
    );
  };
  load();
  window.addEventListener(PROJECTS_CHANGED, load);

  const errorBar = (text: string | undefined): void => notify.errorBar("agents.tree", text);

  const patch = async (p: AgentsTreePatch): Promise<boolean> => {
    try {
      const reply = await ctx.store.patchTree(p);
      if (reply.error === "activeView") notify.notice(S.activeView);
      else if (reply.error === "invalid") errorBar(S.updateFailed);
      return !reply.error;
    } catch {
      errorBar(S.updateFailed);
      return false;
    }
  };

  const addProject = async (path: string): Promise<void> => {
    await addProjectAt(ctx, path);
  };

  const emptyBlock = (noAccount: boolean): HTMLElement => {
    const wrap = mk("div", "ag-treeempty", { role: "none" });
    wrap.append(mk("strong", "", {}, noAccount ? P.noAccountTitle : P.noProjectsTitle), mk("p", "", {}, noAccount ? P.noAccountText : P.noProjectsText));
    const primary = mk("button", "nc-btn", { type: "button", "data-size": "sm", "data-variant": "primary", [noAccount ? "data-add-account" : "data-add-project"]: "" });
    primary.textContent = noAccount ? P.addAccount : P.addProject;
    wrap.append(primary);
    const list = noAccount ? [] : suggestions.get();
    if (list.length) {
      wrap.append(mk("span", "nc-label", {}, S.suggestions));
      for (const sg of list) {
        const b = mk("button", "nc-btn ag-treeempty-add", { type: "button", "data-size": "sm", "data-variant": "quiet", "data-suggest": sg.path, title: sg.path });
        b.append(icon("plus"), mk("span", "nc-trunc", {}, sg.name));
        wrap.append(b);
      }
    }
    return wrap;
  };

  const sessionRow = (r: TreeSessionRow, selected: boolean, checked: boolean, now: number): HTMLElement => {
    const s = r.session;
    const row = mk("div", `nc-tree-row${r.foreign ? " ag-foreign" : ""}`, {
      role: "treeitem",
      "data-item": "",
      "data-key": r.rowKey,
      "data-id": r.id,
      draggable: "true",
      "aria-level": String(r.depth + 1),
      "aria-selected": String(selected),
      title: statusTip(s, now),
    });
    row.style.setProperty("--d", String(r.depth));
    if (checked) row.setAttribute("data-checked", "");
    row.append(mk("span", "nc-tree-chev", { "aria-hidden": "true" }));
    if (r.external) {
      const link = markSpan("link", S.externalMark);
      link.classList.add("ag-lead");
      row.append(link);
    }
    row.append(statusMark(statusKey(s), statusLabel(s)));
    row.append(mk("span", `nc-tree-name${r.name === S.newSession ? " ag-new" : ""}`, {}, r.name));
    let ctxNum: HTMLElement | undefined;
    const pct = s.contextPercent;
    if (typeof pct === "number" && s.status !== "stopped" && s.status !== "exited") {
      const warn = setting<number | undefined>("usage.context.warn") ?? 20;
      const crit = setting<number | undefined>("usage.context.crit") ?? 50;
      const shown = Math.round(Math.max(0, Math.min(100, pct)));
      const num = mk("span", "ag-ctxnum", { title: fillTip(S.contextTitle, { n: shown }) }, `${shown}%`);
      if (pct >= crit) num.setAttribute("data-tone", "crit");
      else if (pct >= warn) num.setAttribute("data-tone", "warn");
      ctxNum = num;
    }
    if (r.hanging) row.append(markSpan("alert", S.hangingMark));
    if (r.pin) row.append(markSpan("pin", r.pin === "top" ? S.pinTop : S.pinBottom));
    if (r.owner) row.append(mk("small", "nc-tree-end", {}, r.owner));
    if (checked) row.append(icon("check"));
    if (ctxNum) row.append(ctxNum);
    return row;
  };

  const markSpan = (name: string, title: string): HTMLElement => {
    const m = mk("span", "nc-tree-mark", { title });
    m.append(icon(name));
    return m;
  };

  const frozen = new Map<string, string>();
  /** Manual mode freezes positions, as in 1.x: record what each expanded project shows (the server prepends only missing ids). */
  const freezeShown = (): void => {
    const shown = new Map<string, string[]>();
    for (const r of rows) if (r.kind === "session" && r.id) shown.set(r.projectKey, [...(shown.get(r.projectKey) ?? []), r.id]);
    for (const [key, ids] of shown) {
      const sig = ids.join("\n");
      if (frozen.get(key) === sig) continue;
      frozen.set(key, sig);
      void ctx.store.patchTree({ op: "freeze", node: key, ids }).catch(() => undefined);
    }
  };

  const render = (): void => {
    const tree = ctx.store.tree.get();
    const sessions = ctx.store.sessions.get();
    const focus = ctx.focus.get();
    const selection = ctx.selection.get();
    const prj = projects.get();
    const acc = accounts.get();
    const filter = opts.filter?.get() ?? null;
    const isLoaded = loaded.get();
    const accsLoaded = accountsLoaded.get();
    const sugg = suggestions.get();
    void sugg;
    const share = setting<boolean | undefined>("agents.accounts.shareProjects");
    const showOwner = setting<boolean | undefined>("agents.accounts.showOwner");
    const showAll = setting<boolean | undefined>("agents.accounts.showAllSessions");
    const cap = setting<number | undefined>("agents.maxSessionsPerProject");
    if (!tree) {
      rows = [];
      box.replaceChildren();
      return;
    }
    if (isLoaded && accsLoaded && prj.length === 0 && sessions.length === 0) {
      rows = [];
      box.replaceChildren(emptyBlock(noAccounts(acc)));
      return;
    }
    const keep = new Set<string>(selection);
    if (focus?.kind === "session") keep.add(focus.id);
    rows = buildRows({
      sessions,
      tree,
      projects: prj,
      accounts: acc,
      shareProjects: share,
      showOwner,
      showAllSessions: showAll,
      cap: typeof cap === "number" ? cap : undefined,
      keep,
      visible: filter?.ids ?? null,
      snippets: filter?.snippets,
    });
    if (tree.sort === "manual" && !filter) freezeShown();

    const active = document.activeElement as HTMLElement | null;
    const focusKey = active && box.contains(active) ? active.closest<HTMLElement>(".nc-tree-row")?.dataset.key : undefined;
    const now = Date.now();
    const out: HTMLElement[] = [];
    for (const r of rows) {
      if (r.kind === "divider") {
        out.push(mk("div", "ag-div", { role: "separator" }));
        out[out.length - 1]!.append(mk("span", "nc-label", {}, S.dividerIdle));
        continue;
      }
      if (r.kind === "empty") {
        out.push(mk("div", "ag-none", { role: "none" }, S.noSessionsListed));
        continue;
      }
      if (r.kind === "session") {
        const selected = focus?.kind === "session" && focus.id === r.id;
        const checked = selection.includes(r.id) && (selection.length > 1 || !selected);
        out.push(sessionRow(r, selected, checked, now));
        if (r.snippet) {
          const snip = mk("small", "ag-snip nc-trunc", { role: "none" }, r.snippet);
          snip.style.setProperty("--d", String(r.depth));
          out.push(snip);
        }
        continue;
      }
      const isFolder = r.kind === "folder";
      const selected = isFolder ? focus?.kind === "folder" && focus.id === r.id : focus?.kind === "project" && focus.key === r.projectKey;
      const row = mk("div", "nc-tree-row", {
        role: "treeitem",
        "data-item": "",
        "data-key": r.rowKey,
        "data-collapse": r.collapseKey,
        draggable: "true",
        "aria-level": String(r.depth + 1),
        "aria-expanded": String(!r.collapsed),
        "aria-selected": String(selected),
      });
      row.style.setProperty("--d", String(r.depth));
      const chev = mk("span", "nc-tree-chev", { "aria-hidden": "true" });
      chev.append(icon("chevron-right"));
      row.append(chev);
      if (isFolder) row.append(icon("folder"));
      const name = mk("span", "nc-tree-name", {}, r.name);
      if (r.kind === "project") {
        row.dataset.project = r.projectKey;
        if (r.suffix) name.append(" ", mk("small", "ag-suffix", {}, r.suffix));
        row.title = fillTip(S.projectTip, { path: r.path, state: r.rolled?.label ?? S.statusIdle, count: r.count });
      }
      row.append(name);
      if (r.collapsed && r.rolled && (r.rolled.key === "error" || r.rolled.key === "exited" || r.rolled.key === "waiting")) {
        const roll = mk("span", "nc-tree-roll");
        roll.append(statusMark(r.rolled.key, r.rolled.label));
        row.append(roll);
      }
      if (r.kind === "project") {
        const add = mk("button", "nc-btn ag-add", { "data-size": "sm", "data-variant": "quiet", "data-icon": "", type: "button", tabindex: "-1", "data-add": r.projectKey, title: S.newSessionButton, "aria-label": S.newSessionButton });
        add.append(icon("plus"));
        row.append(add);
      }
      out.push(row);
    }
    box.replaceChildren(...out);
    if (focusKey) {
      const again = [...box.querySelectorAll<HTMLElement>(".nc-tree-row")].find((x) => x.dataset.key === focusKey);
      if (again) {
        // The roving tabindex is set by a MutationObserver, after this point: a row without one cannot take focus.
        again.tabIndex = 0;
        again.focus({ preventScroll: true });
      }
    }
  };

  const rowOf = (key: string): TreeRow | undefined => rows.find((r) => "rowKey" in r && r.rowKey === key);

  box.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("[data-add-account]")) {
      e.stopImmediatePropagation();
      go("settings", { page: "agents.accounts" });
      return;
    }
    if (t.closest("[data-add-project]")) {
      e.stopImmediatePropagation();
      void ask.file({ mode: "folder", title: P.addProjectTitle, nameLabel: P.projectNameOptional }).then((path) => (path ? addProject(path) : undefined));
      return;
    }
    const sg = t.closest<HTMLElement>("[data-suggest]");
    if (sg) {
      e.stopImmediatePropagation();
      void addProject(sg.dataset.suggest!);
      return;
    }
    const add = t.closest<HTMLElement>("[data-add]");
    if (add) {
      e.stopImmediatePropagation();
      opts.newSession?.(add.dataset.add!);
      return;
    }
    viaClick = true;
    modCtrl = e.ctrlKey || e.metaKey;
    // The tree rebuilds its rows on the first click, so a native dblclick lands on a detached row: count clicks here.
    if (e.detail === 2 && !modCtrl && !e.shiftKey) {
      const row = t.closest<HTMLElement>(".nc-tree-row");
      const r = row ? rowOf(row.dataset.key ?? "") : undefined;
      if (r?.kind === "session") opts.openSession?.(r.id);
    }
  });

  const toggle = (r: TreeRow, open: boolean): void => {
    if (r.kind === "folder" || r.kind === "project") void patch({ op: "collapse", key: r.collapseKey, collapsed: !open });
  };

  const rf = treeView(box, {
    // Type-ahead would swallow the single-letter list commands (J, D, S).
    typeahead: false,
    onActivate(row: HTMLElement) {
      const clicked = viaClick;
      const ctrl = modCtrl;
      viaClick = false;
      modCtrl = false;
      const r = rowOf(row.dataset.key ?? "");
      if (!r) return;
      if (r.kind === "session") {
        if (clicked && ctrl) {
          const cur = ctx.selection.get();
          ctx.selection.set(cur.includes(r.id) ? cur.filter((x) => x !== r.id) : [...cur, r.id]);
          return;
        }
        ctx.selection.set([r.id]);
        ctx.open({ kind: "session", id: r.id });
        return;
      }
      if (r.kind !== "folder" && r.kind !== "project") return;
      ctx.selection.set([]);
      ctx.open(r.kind === "folder" ? { kind: "folder", id: r.id } : { kind: "project", key: r.projectKey });
      if (clicked) {
        if (r.collapsed) toggle(r, true);
      } else toggle(r, r.collapsed);
    },
    onToggle(row: HTMLElement, open: boolean) {
      const r = rowOf(row.dataset.key ?? "");
      if (r) toggle(r, open);
    },
  });

  box.addEventListener("contextmenu", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".nc-tree-row");
    const r = row ? rowOf(row.dataset.key ?? "") : undefined;
    if (!r || !opts.rowMenu) return;
    e.preventDefault();
    let ids: string[];
    if (r.kind === "session") {
      const sel = ctx.selection.get();
      ids = sel.includes(r.id) ? [...sel] : [r.id];
    } else if (r.kind === "folder" || r.kind === "project") ids = [r.collapseKey];
    else return;
    opts.rowMenu(ids, { x: e.clientX, y: e.clientY });
  });

  const clearMarks = (): void => {
    for (const x of box.querySelectorAll("[data-dim],[data-drop]")) {
      x.removeAttribute("data-dim");
      x.removeAttribute("data-drop");
    }
  };

  box.addEventListener("dragstart", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".nc-tree-row");
    if (!row) return;
    dragKey = row.dataset.key ?? null;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", dragKey ?? "");
    }
    row.setAttribute("data-dim", "");
  });
  box.addEventListener("dragend", () => {
    dragKey = null;
    clearMarks();
  });
  box.addEventListener("dragleave", (e) => {
    (e.target as HTMLElement).closest?.(".nc-tree-row")?.removeAttribute("data-drop");
  });
  box.addEventListener("dragover", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".nc-tree-row");
    if (!dragKey || !row || row.dataset.key === dragKey) return;
    const result = dropPatches(rows, dragKey, row.dataset.key ?? "", "normal");
    if (!result) return;
    e.preventDefault();
    for (const x of box.querySelectorAll("[data-drop]")) x.removeAttribute("data-drop");
    row.setAttribute("data-drop", "");
  });
  box.addEventListener("drop", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".nc-tree-row");
    if (!dragKey || !row) return;
    e.preventDefault();
    const from = dragKey;
    dragKey = null;
    clearMarks();
    void drop(from, row.dataset.key ?? "");
  });

  const drop = async (from: string, to: string): Promise<void> => {
    const tree = ctx.store.tree.get();
    if (!tree) return;
    const result = dropPatches(rows, from, to, tree.view);
    if (!result) return;
    if ("error" in result) {
      notify.notice(S.activeView);
      return;
    }
    for (const p of result.patches) if (!(await patch(p))) return;
    const first = result.patches[0];
    if (first?.op === "moveToFolder" && first.folder) {
      const name = ctx.store.tree.get()?.folders.find((f) => f.id === first.folder)?.name;
      if (name) notify.notice(fillTip(S.movedToFolder, { name }));
    }
  };

  const idOf = (r: TreeRow): string | undefined => (r.kind === "session" ? r.id : r.kind === "project" ? r.projectKey : r.kind === "folder" ? r.id : undefined);
  const reorder = (dir: 1 | -1): void => {
    const key = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>(".nc-tree-row")?.dataset.key ?? box.querySelector<HTMLElement>(".nc-tree-row[aria-selected='true']")?.dataset.key;
    const r = key ? rowOf(key) : undefined;
    if (!r || (r.kind !== "session" && r.kind !== "project" && r.kind !== "folder")) return;
    const at = r.displayed.indexOf(idOf(r)!);
    const neighbour = at < 0 ? undefined : r.displayed[at + dir];
    const target = neighbour === undefined ? undefined : rows.find((x) => x.kind === r.kind && idOf(x) === neighbour && (x.kind !== "session" || r.kind !== "session" || x.node === r.node));
    if (target && "rowKey" in target) void drop(r.rowKey, target.rowKey);
  };
  const st = stateFor(ctx);
  st.reorder = reorder;

  const stop = effect(render);
  // A session of a project missing from the list: reload the list once per new project key.
  const known = new Set<string>();
  const offSessions = ctx.store.sessions.subscribe((list) => {
    if (opts.projects) return;
    const have = new Set(projects.get().map((p) => p.key));
    const fresh = list.some((s) => s.project && !have.has(s.project) && !known.has(s.project));
    if (!fresh) return;
    for (const s of list) if (s.project) known.add(s.project);
    load();
  });

  return () => {
    alive = false;
    if (st.reorder === reorder) st.reorder = undefined;
    window.removeEventListener(PROJECTS_CHANGED, load);
    stop();
    offSessions();
    rf?.destroy?.();
    box.remove();
  };
}
