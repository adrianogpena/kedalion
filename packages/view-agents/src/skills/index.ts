import type { SkillEntry, SkillState } from "@kedalion/contract/agents";
import { config, setting } from "../../../ui/src/core/config";
import { notify as realNotify, type Notify } from "../../../ui/src/core/services";
import type { AgentsCtx } from "../ctx";
import { agentsSkillsStrings as S } from "@kedalion/strings";
import "../css/accounts.css";

export interface SkillsPageOptions {
  /** Back button; default returns the pane to no focus. */
  onBack?: () => void;
  notify?: Pick<Notify, "notice">;
  copy?: (text: string) => Promise<void> | void;
}

type Tab = "skills" | "agents";
type Load = { kind: "loading" } | { kind: "failed" } | { kind: "ok"; skills: SkillEntry[]; label: string };

const GROUPS: [SkillState, string][] = [
  ["on", S.groupOn],
  ["name-only", S.groupNameOnly],
  ["user-invocable-only", S.groupUserOnly],
  ["off", S.groupOff],
];
const FIELDS = ["argument-hint", "allowed-tools", "tools", "model"] as const;

const byName = (a: SkillEntry, b: SkillEntry) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(label: string, action: string): HTMLButtonElement {
  const b = h("button", "nc-btn", label);
  b.type = "button";
  b.dataset.size = "sm";
  b.dataset.sk = action;
  return b;
}

export function mountSkillsPage(el: HTMLElement, ctx: AgentsCtx, opts: SkillsPageOptions = {}): () => void {
  const notice = (opts.notify ?? realNotify).notice;
  const copy = opts.copy ?? ((t: string) => navigator.clipboard.writeText(t));
  let tab: Tab = "skills";
  let load: Load = { kind: "loading" };
  const open = new Set<string>();
  let seq = 0;
  let gone = false;

  const root = h("div", "ag-skills-page");
  el.append(root);

  const folder = (): string | undefined => ctx.ui.get().activeProject ?? undefined;
  const projectName = (f: string | undefined) => (f ? (f.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? f) : S.global);

  async function fetchAll(): Promise<void> {
    const mine = ++seq;
    load = { kind: "loading" };
    draw();
    const f = folder();
    try {
      const [skills, accts] = await Promise.all([ctx.call("skills", f ? { folder: f } : {}), ctx.call("accounts.list", {}).catch(() => null)]);
      if (gone || mine !== seq) return;
      const active = accts?.accounts.find((a) => a.id === accts.active);
      load = { kind: "ok", skills: skills.skills, label: `${active?.label ?? ""}${active ? " · " : ""}${projectName(f)}` };
    } catch {
      if (gone || mine !== seq) return;
      load = { kind: "failed" };
    }
    draw();
  }

  function row(x: SkillEntry): HTMLLIElement {
    const li = h("li", "ag-skrow");
    const isOpen = open.has(`${x.kind}:${x.name}`);
    const b = h("button", "ag-skbtn");
    b.type = "button";
    b.dataset.sk = "toggle";
    b.dataset.key = `${x.kind}:${x.name}`;
    b.setAttribute("aria-expanded", String(isOpen));
    const name = h("span", "ag-skname", x.name);
    if (x.source === "project") {
      const badge = h("span", "nc-badge", S.projectBadge);
      badge.dataset.variant = "quiet";
      name.append(" ", badge);
    }
    const desc = h("span", "ag-skdesc nc-trunc", x.description);
    desc.title = x.description;
    b.append(name, desc);
    li.append(b);
    if (isOpen) {
      const dl = h("dl", "nc-kv ag-skdet");
      const add = (k: string, v: string) => dl.append(h("dt", undefined, k), h("dd", undefined, v));
      for (const k of FIELDS) if (x.details.fields[k]) add(k, x.details.fields[k]!);
      add(S.fieldFile, x.details.file);
      if (x.details.modified > 0) add(S.fieldModified, new Date(x.details.modified).toLocaleString());
      const cp = button(S.copyPath, "path");
      cp.dataset.key = `${x.kind}:${x.name}`;
      li.append(dl, cp);
    }
    return li;
  }

  function draw(): void {
    root.replaceChildren();
    const head = h("header", "ag-head");
    const back = button(S.back, "back");
    head.append(back, h("h2", undefined, S.title), h("span", "ag-grow"));
    if (load.kind === "ok") head.append(h("span", "ag-muted", load.label));
    const page = h("div", "ag-page");

    const seg = h("div", "nc-seg");
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", S.tabsLabel);
    for (const [v, label] of [["skills", S.tabSkills], ["agents", S.tabAgents]] as const) {
      const l = h("label");
      const i = h("input");
      i.type = "radio";
      i.name = "sk";
      i.value = v;
      i.checked = tab === v;
      l.append(i, ` ${label}`);
      seg.append(l);
    }
    page.append(seg);

    if (load.kind === "loading") {
      const p = h("p", "ag-line");
      p.setAttribute("role", "status");
      const sp = h("span", "nc-spin");
      p.append(sp, ` ${S.loading}`);
      page.append(p);
    } else if (load.kind === "failed") {
      const box = h("div", "nc-error");
      box.setAttribute("role", "alert");
      box.append(h("div", "nc-error-text", S.failed), button(S.retry, "retry"));
      page.append(box);
    } else {
      const want = tab === "skills" ? "skill" : "agent";
      const list = load.skills.filter((x) => x.kind === want);
      if (list.length === 0) page.append(h("p", "ag-line", tab === "skills" ? S.emptySkills : S.emptyAgents));
      else if (tab === "agents") {
        const ul = h("ul", "ag-sk");
        for (const x of [...list].sort(byName)) ul.append(row(x));
        page.append(ul);
      } else {
        for (const [st, label] of GROUPS) {
          const rows = list.filter((x) => x.state === st).sort(byName);
          if (rows.length === 0) continue;
          const ul = h("ul", "ag-sk");
          for (const x of rows) ul.append(row(x));
          page.append(h("h3", "nc-label", `${label} (${rows.length})`), ul);
        }
      }
    }
    root.append(head, page);
  }

  const find = (key: string | undefined) => (load.kind === "ok" ? load.skills.find((x) => `${x.kind}:${x.name}` === key) : undefined);

  root.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-sk]");
    if (!b) return;
    const a = b.dataset.sk;
    if (a === "back") (opts.onBack ?? (() => ctx.focus.set(null)))();
    else if (a === "retry") void fetchAll();
    else if (a === "toggle") {
      const k = b.dataset.key!;
      if (open.has(k)) open.delete(k);
      else open.add(k);
      draw();
      root.querySelector<HTMLElement>(`[data-key="${k}"]`)?.focus();
    } else if (a === "path") {
      const x = find(b.dataset.key);
      if (x) void Promise.resolve(copy(x.details.file)).then(() => notice(S.pathCopied));
    }
  });
  root.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name !== "sk") return;
    tab = t.value as Tab;
    draw();
  });
  root.addEventListener("keydown", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>(".ag-skbtn");
    if (!b || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    const all = [...root.querySelectorAll<HTMLElement>(".ag-skbtn")];
    const i = all.indexOf(b);
    all[e.key === "ArrowDown" ? Math.min(all.length - 1, i + 1) : Math.max(0, i - 1)]?.focus();
    e.preventDefault();
  });

  let lastProject = folder();
  let lastAccount = setting<string | undefined>("agents.accounts.activeAccount");
  const unsubs = [
    ctx.ui.subscribe(() => {
      const f = folder();
      if (f === lastProject) return;
      lastProject = f;
      void fetchAll();
    }),
    config.subscribe(() => {
      const v = setting<string | undefined>("agents.accounts.activeAccount");
      if (v === lastAccount) return;
      lastAccount = v;
      void fetchAll();
    }),
  ];

  draw();
  void fetchAll();

  return () => {
    gone = true;
    for (const u of unsubs) u();
    root.remove();
  };
}
