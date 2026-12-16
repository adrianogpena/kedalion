import { dashboardTicketsStrings as S } from "@kedalion/strings";
import type { SideCtx, SideRenderer } from "../../types";
import { editTicketDialog, linkPodsDialog, referenceSetting, removeDialog, type Act } from "./dialogs";
import { ago, btn, chip, clear, errCode, errText, fold, h, loadFolds } from "./dom";
import { columnOf, EMPTY_LINK, podId, prTone, type LinkPod, type Ticket, type TicketArg } from "./model";

type Tab = "ov" | "notes" | "sql" | "rest";
const TABS: readonly Tab[] = ["ov", "notes", "sql", "rest"];
const SAVE_MS = 600;

interface FileReply {
  text: string;
  exists?: boolean;
  etag?: string;
  hash?: string;
}

interface Template {
  id: string;
  name: string;
  body: string;
}

export const fillTemplate = (body: string, vars: { key: string; title: string; url: string }): string =>
  body.replace(/\{\{\s*(key|title|url)\s*\}\}/g, (_m, k: "key" | "title" | "url") => vars[k]);

/** An autosaving text editor over `notes-get/-set` or `file-get/-set`; a changed file pauses saving until Reload or Overwrite. */
function fileEditor(el: HTMLElement, t: Ticket, kind: "notes" | "sql" | "rest", act: Act, extra: { templates?: Template[]; url: string; where: string }): { destroy(): void } {
  const get = (): Promise<FileReply> => (kind === "notes" ? act("notes-get", { id: t.id }) : act("file-get", { id: t.id, kind })) as Promise<FileReply>;
  const set = (text: string, tokens: { etag?: string; hash?: string }): Promise<FileReply> => {
    const expected = tokens.etag && tokens.hash ? { etag: tokens.etag, hash: tokens.hash } : undefined;
    return (kind === "notes" ? act("notes-set", { id: t.id, text, expected }) : act("file-set", { id: t.id, kind, text, expected })) as Promise<FileReply>;
  };
  const area = h("textarea", { class: "nc-input tk-edit", "data-note": kind, "aria-label": kind === "notes" ? S.notesAria(t.key) : S.fileAria(kind.toUpperCase()), disabled: "" });
  if (kind !== "notes") area.setAttribute("placeholder", kind === "sql" ? S.placeholderSql : S.placeholderRest);
  const state = h("span", { class: "tk-end tk-faint", "data-note-state": "" }, S.noteState.loading);
  const conflict = h("p", { class: "tk-note", "data-tone": "warn", hidden: "" }, h("span", {}, S.changedOnDisk));
  const toolbar = h("div", { class: "tk-toolbar" });
  let tokens: { etag?: string; hash?: string } = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let paused = false;
  let gone = false;

  const setConflict = (on: boolean): void => {
    paused = on;
    if (on) conflict.removeAttribute("hidden");
    else conflict.setAttribute("hidden", "");
    area.toggleAttribute("disabled", on);
  };
  const apply = (r: FileReply): void => {
    tokens = { etag: r.etag, hash: r.hash };
  };
  const save = async (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!dirty || paused) return;
    dirty = false;
    state.textContent = S.noteState.saving;
    try {
      apply(await set(area.value, tokens));
      if (!gone) state.textContent = S.noteState.saved;
    } catch (e) {
      dirty = true;
      if (errCode(e) === "fileChanged") {
        setConflict(true);
        state.textContent = S.noteState.failed;
      } else state.textContent = errText(e, S.noteState.failed);
    }
  };
  area.addEventListener("input", () => {
    dirty = true;
    state.textContent = S.noteState.saving;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_MS);
  });
  conflict.append(
    btn(S.reload, { "data-reload": "" }, () => {
      void get().then((r) => {
        apply(r);
        area.value = r.text;
        dirty = false;
        setConflict(false);
        state.textContent = S.noteState.saved;
      });
    }),
    btn(S.overwrite, { "data-overwrite": "" }, () => {
      void get().then((r) => {
        apply(r);
        setConflict(false);
        dirty = true;
        return save();
      });
    }),
  );

  if (kind === "notes") {
    const sel = h("select", { class: "nc-input", "data-tpl": "", "aria-label": S.insertTemplate }, h("option", { value: "" }, S.insertTemplate), ...(extra.templates ?? []).map((x) => h("option", { value: x.id }, x.name)));
    sel.addEventListener("change", () => {
      const tpl = extra.templates?.find((x) => x.id === sel.value);
      sel.value = "";
      if (!tpl || paused) return;
      const text = fillTemplate(tpl.body, { key: t.key, title: t.description, url: extra.url });
      const at = area.selectionStart ?? area.value.length;
      area.value = area.value.slice(0, at) + text + area.value.slice(area.selectionEnd ?? at);
      area.dispatchEvent(new Event("input"));
    });
    toolbar.append(sel);
  } else toolbar.append(h("span", { class: "tk-faint tk-mono" }, `${kind}/${t.key}.${kind === "sql" ? "sql" : "curl"}`));
  toolbar.append(state);
  const foot = h("small", { class: "tk-faint" }, kind === "notes" ? `${S.notesWhere(t.key, extra.where)} · ${S.autosave}` : S.queryFileNote);
  el.append(toolbar, conflict, h("div", { class: "tk-side-sec" }, area, foot));

  void get().then(
    (r) => {
      if (gone) return;
      apply(r);
      area.value = r.text;
      area.removeAttribute("disabled");
      state.textContent = S.noteState.saved;
    },
    (e) => {
      state.textContent = errText(e, S.noteState.failed);
      area.value = "";
    },
  );

  return {
    destroy() {
      gone = true;
      if (dirty && !paused) void save();
      if (timer) clearTimeout(timer);
    },
  };
}

export const sideRenderer: SideRenderer = {
  type: "ticket",
  mount(el, arg, ctx: SideCtx) {
    const a = arg as TicketArg;
    const data = a.data;
    let t: Ticket | undefined = data.tickets.find((x) => x.id === a.id);
    let tab: Tab = "ov";
    let folds: Record<string, boolean> = {};
    let editor: { destroy(): void } | undefined;
    let removed = false;
    const act: Act = (action, payload) => ctx.act("tickets", action, payload);
    const link = (): typeof EMPTY_LINK => (t ? (data.links?.[t.id] ?? EMPTY_LINK) : EMPTY_LINK);
    if (t) ctx.setTitle(t.key);

    const patch = (reply: unknown): void => {
      const r = reply as Partial<Ticket> | null;
      if (t && r && typeof r === "object" && r.id === t.id) t = { ...t, ...r };
      draw();
    };

    const pair = (label: string, ...kids: (Node | string)[]): HTMLElement => h("span", { class: "tk-pair" }, h("span", { class: "tk-faint" }, label), ...kids);

    const overview = (box: HTMLElement, tk: Ticket): void => {
      const l = link();
      const jiraUrl = data.jiraBaseUrl ? `${data.jiraBaseUrl.replace(/\/$/, "")}/browse/${tk.key}` : "";
      const dr = data.drift?.[tk.id];
      const jira = data.jira?.[tk.key.toUpperCase()];
      const sel = h("select", { class: "nc-input", "data-move": "", "aria-label": S.column }, ...data.statuses.map((c) => h("option", { value: c }, c)));
      sel.value = columnOf(tk, data.statuses);
      sel.addEventListener("change", () => {
        const status = sel.value;
        void act("move", { id: tk.id, status, index: 0 }).then(() => {
          if (t) t = { ...t, status };
          draw();
        }).catch(() => {});
      });
      const auto = h("select", { class: "nc-input", "data-auto": "", "aria-label": S.autoMoveSetting }, h("option", { value: "null" }, S.boardDefault), h("option", { value: "true" }, S.on), h("option", { value: "false" }, S.off));
      auto.value = String(tk.autoMove);
      auto.addEventListener("change", () => {
        const value = auto.value === "null" ? null : auto.value === "true";
        void act("set-auto-move", { id: tk.id, value }).then(() => patch({ id: tk.id, autoMove: value })).catch(() => {});
      });
      box.append(
        h(
          "div",
          { class: "tk-side-sec" },
          h("div", { class: "tk-chips" }, dr && !dr.muted && chip(S.driftFlag(dr.direction, dr.expected), "warn"), tk.reference && chip(`${referenceSetting().label} ${tk.reference}`)),
          h("b", {}, `${tk.key} ${tk.description}`.trim()),
          h("div", { class: "tk-pairs" }, pair(S.status, jira?.status ?? S.noJira), jira?.priority ? pair(S.priority, jira.priority) : "", jira?.assignee ? pair(S.assignee, jira.assignee) : "", pair(S.column, sel), pair(S.autoMoveSetting, auto)),
          h("div", { class: "tk-pair" }, h("span", { class: "tk-faint" }, S.description), tk.description || S.noDescription),
          h("div", { class: "tk-chips" }, jiraUrl && btn(S.openInBrowser, { "data-open": "" }, () => globalThis.window?.open(jiraUrl, "_blank", "noopener")), btn(S.edit, { "data-edit": "" }, () => editTicketDialog(tk, act, patch)), btn(S.remove, { "data-variant": "danger", "data-remove": "" }, () => removeDialog(tk, act, () => {
            removed = true;
            ctx.close();
          }))),
        ),
      );
      const prs = l.prs.map((p) => h("button", { type: "button", class: "nc-mrow", "data-pr": String(p.number) }, h("div", { class: "nc-mrow-main" }, h("span", { class: "nc-mrow-name" }, p.title), h("div", { class: "nc-mrow-meta" }, h("span", {}, `${p.repo}#${p.number}`))), h("span", { class: prTone(p) ? `nc-chip nc-tone-${prTone(p)}` : "nc-chip" }, p.state)));
      for (const b of prs) b.addEventListener("click", () => {
        const pr = l.prs.find((x) => String(x.number) === b.getAttribute("data-pr"));
        if (pr?.url) globalThis.window?.open(pr.url, "_blank", "noopener");
      });
      box.append(fold("t-pr", S.prs(l.prs.length), folds, true, ...(prs.length ? prs : [h("span", { class: "tk-faint" }, S.noPrs)])));

      const own = [...l.autoPods, ...l.manualPods];
      const manual = new Set(tk.podLinks);
      const podRow = (p: LinkPod): HTMLElement => {
        const id = podId(p);
        const row = h("div", { class: "tk-chips" }, h("span", { class: "tk-mono" }, p.name), p.status && chip(p.status, p.healthy ? "ok" : "warn"));
        if (manual.has(id)) row.append(btn(S.unlink, { "data-unlink": id }, () => void act("link-pod", { id: tk.id, pod: id, linked: false }).then(() => patch({ id: tk.id, podLinks: tk.podLinks.filter((x) => x !== id) })).catch(() => {})));
        return row;
      };
      box.append(
        fold("t-pods", S.pods(own.length), folds, true, ...(own.length ? own.map(podRow) : [h("span", { class: "tk-faint" }, S.noPods)]), btn(S.linkPod, { "data-link-pods": "" }, () => linkPodsDialog(tk, data.pods ?? [], act, (podLinks) => patch({ id: tk.id, podLinks })))),
      );

      const jiraStatus = jira?.status ?? "";
      const flag = h("dd", {});
      if (tk.jiraMuted) flag.append(S.muted(tk.jiraMuted), " ", btn(S.unmute, { "data-unmute": "" }, () => void act("set-jira-muted", { id: tk.id, value: "" }).then(() => patch({ id: tk.id, jiraMuted: undefined })).catch(() => {})));
      else if (dr) flag.append(S.driftFlag(dr.direction, dr.expected), " ", btn(S.mute, { "data-mute": "" }, () => void act("set-jira-muted", { id: tk.id, value: jiraStatus }).then(() => patch({ id: tk.id, jiraMuted: jiraStatus })).catch(() => {})));
      else flag.append(S.none);
      const kv = h(
        "dl",
        { class: "tk-kv" },
        h("dt", {}, S.kvAliases), h("dd", {}, tk.aliases.join(", ") || "—"),
        h("dt", {}, S.kvBranches), h("dd", { class: "tk-mono" }, l.branches.join(", ") || "—"),
        h("dt", {}, S.kvAutoMove), h("dd", {}, tk.autoMove === null ? S.boardDefault : tk.autoMove ? S.on : S.off),
        h("dt", {}, S.kvMoved), h("dd", {}, tk.movedAt ? ago(tk.movedAt) : "—"),
        h("dt", {}, S.kvAutoMoved), h("dd", {}, tk.autoMovedAt ? ago(tk.autoMovedAt) : "—"),
        h("dt", {}, S.kvJira), flag,
      );
      box.append(fold("t-meta", S.board, folds, false, kv));
    };

    const draw = (): void => {
      editor?.destroy();
      editor = undefined;
      clear(el);
      if (!t || removed) {
        el.append(h("div", { class: "tk-hint" }, h("b", {}, S.removed)));
        return;
      }
      const tk = t;
      const tabs = h("div", { class: "tk-tabs", role: "tablist" });
      for (const id of TABS) {
        const b = h("button", { type: "button", class: "nc-btn", role: "tab", "data-tab": id, "data-variant": "quiet", "data-size": "sm", "aria-selected": String(id === tab) }, S.tabs[id]);
        b.addEventListener("click", () => {
          tab = id;
          draw();
        });
        tabs.append(b);
      }
      el.append(tabs);
      if (tab === "ov") return overview(el, tk);
      const url = data.jiraBaseUrl ? `${data.jiraBaseUrl.replace(/\/$/, "")}/browse/${tk.key}` : "";
      const folder = typeof ctx.config.notesFolder === "string" && ctx.config.notesFolder ? ctx.config.notesFolder : "<app home>/tickets";
      if (tab === "notes") {
        void (act("templates-get") as Promise<Template[]>).catch(() => [] as Template[]).then((templates) => {
          if (tab !== "notes" || removed) return;
          editor = fileEditor(el, tk, "notes", act, { templates: Array.isArray(templates) ? templates : [], url, where: folder });
        });
        return;
      }
      editor = fileEditor(el, tk, tab, act, { url, where: folder });
    };

    void loadFolds().then((f) => {
      folds = f;
      draw();
    });
    draw();

    return {
      destroy() {
        editor?.destroy();
        clear(el);
      },
    };
  },
};
