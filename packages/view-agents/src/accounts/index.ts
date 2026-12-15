import type { AccountAdminError, AccountPrefsMap, AgentAccount, AgentsUsage, PlanKind, ShareCounts, StatuslineInstallError } from "@kedalion/contract/agents";
import { statuslineRow } from "@kedalion/nocturne/account-card.js";
import { onTopic as socketOnTopic } from "../../../ui/src/core/socket";
import { registerSettingsPage } from "../../../ui/src/core/registry";
import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../../../ui/src/core/services";
import { call as realCall } from "../api";
import { agentsAccountsStrings as S } from "@kedalion/strings";
import "../css/accounts.css";

export const PAGE_ID = "agents.accounts";
export const SHAREABLE = ["skills", "agents", "commands", "CLAUDE.md", "settings.json", "plugins", "projects"] as const;
const DEFAULT_SHARE = ["skills", "agents", "commands", "CLAUDE.md"];
const ERROR_KEY = "agents.accounts";

export interface AccountsDeps {
  call: typeof realCall;
  ask: Pick<Ask, "confirm">;
  notify: Pick<Notify, "notice" | "errorBar">;
  onTopic: (name: string, fn: (data: unknown) => void) => () => void;
}

const fmt = (s: string, p: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(p[k] ?? ""));

const ADMIN_ERRORS: Record<AccountAdminError, string> = {
  invalidName: S.errInvalidName,
  exists: S.errExists,
  default: S.errDefault,
  notFound: S.errNotFound,
  failed: S.errFailed,
  busy: S.errBusy,
};
const adminError = (e: string) => ADMIN_ERRORS[e as AccountAdminError] ?? S.errFailed;

const CANT: Partial<Record<StatuslineInstallError, string>> = {
  notRegistered: S.statuslineCantNotRegistered,
  sharedSettings: S.statuslineCantShared,
  invalidSettings: S.statuslineCantInvalid,
};

const PLAN_LABEL: Record<PlanKind, string> = { subscription: S.planSubscription, budget: S.planBudget, both: S.planBoth };

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(label: string, attrs: Record<string, string> = {}, variant?: string): HTMLButtonElement {
  const b = h("button", "nc-btn", label);
  b.type = "button";
  b.dataset.size = "sm";
  if (variant) b.dataset.variant = variant;
  for (const [k, v] of Object.entries(attrs)) b.dataset[k] = v;
  return b;
}

function badge(text: string, variant: string): HTMLElement {
  const b = h("span", "nc-badge", text);
  b.dataset.variant = variant;
  return b;
}

function field(label: string, input: HTMLElement, id: string): HTMLElement {
  const l = h("label", undefined, label);
  l.htmlFor = id;
  const w = h("div", "nc-field");
  w.append(l, input);
  return w;
}

function textInput(id: string, name: string, value: string, extra: Partial<HTMLInputElement> = {}): HTMLInputElement {
  const i = h("input", "nc-input");
  i.id = id;
  i.name = name;
  i.value = value;
  i.autocomplete = "off";
  Object.assign(i, extra);
  return i;
}

interface AddForm {
  name: string;
  share: Set<string>;
  err: string;
  busy: boolean;
}
interface EditForm {
  id: string;
  share: Set<string> | null;
  err: string;
  busy: boolean;
}

/** Mounts the account cards (Settings > Agents > Accounts). Calls go through `deps` so tests can fake them. */
export function mountAccountsPage(el: HTMLElement, deps: Partial<AccountsDeps> = {}): () => void {
  const d: AccountsDeps = {
    call: deps.call ?? realCall,
    ask: deps.ask ?? realAsk,
    notify: deps.notify ?? realNotify,
    onTopic: deps.onTopic ?? socketOnTopic,
  };
  let gone = false;
  let state: "loading" | "ok" | "failed" = "loading";
  let accounts: AgentAccount[] = [];
  let active = "";
  let installed: Record<string, { installed: boolean; previous: string | null }> = {};
  let prefs: AccountPrefsMap = {};
  let usage: AgentsUsage | null = null;
  const cant = new Map<string, string>();
  let busy = false;
  let adding: AddForm | null = null;
  let editing: EditForm | null = null;
  const open = new Set<string>();
  const drafts = new Map<string, string>();
  const formErr = new Map<string, string>();

  const root = h("section", "nc-setrows ag-accts");
  root.setAttribute("aria-label", S.title);
  el.append(root);

  const labelOf = (id: string) => accounts.find((a) => a.id === id)?.label ?? id;
  const errBar = (text: string) => d.notify.errorBar(ERROR_KEY, text);
  const clearErr = () => d.notify.errorBar(ERROR_KEY, undefined);

  async function loadAll(): Promise<void> {
    try {
      const [list, st, pf] = await Promise.all([
        d.call("accounts.list", {}),
        d.call("statusline.status", {}).catch(() => ({ accounts: {} as typeof installed })),
        d.call("accounts.prefs.get", {}).catch(() => ({}) as AccountPrefsMap),
      ]);
      if (gone) return;
      accounts = list.accounts;
      active = list.active;
      installed = st.accounts;
      prefs = pf;
      state = "ok";
    } catch {
      if (gone) return;
      state = "failed";
    }
    draw();
  }

  async function refreshStatus(): Promise<void> {
    try {
      installed = (await d.call("statusline.status", {})).accounts;
    } catch {
      /* keeps the last known state */
    }
  }

  const detectedKind = (id: string) => usage?.accounts.find((a) => a.id === id)?.detectedPlanKind ?? null;
  const calibOf = (id: string) => (usage?.calibration ?? []).filter((r) => r.account === id).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
  const otherOf = (id: string) => (usage?.otherUsage ?? []).filter((r) => r.account === id).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];

  function shareBlock(form: { share: Set<string> }, legend: string, scope: string): HTMLElement {
    const fs = h("fieldset");
    fs.append(h("legend", "nc-label", legend));
    for (const s of SHAREABLE) {
      const l = h("label", "nc-check");
      const c = h("input");
      c.type = "checkbox";
      c.dataset.sh = s;
      c.dataset.scope = scope;
      c.checked = form.share.has(s);
      l.append(c, ` ${s}`);
      fs.append(l);
    }
    if (form.share.has("settings.json")) fs.append(h("small", "ag-muted", S.noteSettingsJson));
    if (form.share.has("projects")) fs.append(h("small", "ag-muted", S.noteProjects));
    return fs;
  }

  function addForm(f: AddForm): HTMLElement {
    const box = h("form", "ag-acct-form");
    box.dataset.form = "add";
    box.noValidate = true;
    box.append(h("h4", "nc-label", S.addTitle));
    const name = textInput("aa-name", "name", f.name, { placeholder: S.folderPlaceholder });
    name.dataset.draft = "add-name";
    box.append(field(S.folderName, name, "aa-name"), shareBlock(f, S.shareLegend, "add"));
    const err = h("small", "nc-field-error ag-acct-err", f.err);
    err.setAttribute("role", "alert");
    const submit = h("button", "nc-btn", S.addSubmit);
    submit.type = "submit";
    submit.dataset.variant = "primary";
    submit.dataset.size = "sm";
    submit.disabled = f.busy;
    const row = h("div", "nc-acct-row");
    row.append(submit, btn(S.cancel, { ac: "add-cancel" }), h("small", "ag-muted", S.addNote));
    box.append(err, row);
    return box;
  }

  function editForm(f: EditForm): HTMLElement {
    const box = h("div", "ag-acct-form");
    box.dataset.form = "edit";
    box.append(h("h4", "nc-label", fmt(S.editSharedTitle, { label: labelOf(f.id) })));
    if (!f.share) box.append(h("small", "ag-muted", S.loading));
    else box.append(shareBlock({ share: f.share }, S.editSharedLegend, "edit"));
    const err = h("small", "nc-field-error ag-acct-err", f.err);
    err.setAttribute("role", "alert");
    const apply = btn(S.apply, { ac: "edit-apply" }, "primary");
    apply.disabled = !f.share || f.busy;
    const row = h("div", "nc-acct-row");
    row.append(apply, btn(S.cancel, { ac: "edit-cancel" }));
    box.append(err, row);
    return box;
  }

  function calibForm(a: AgentAccount): HTMLElement {
    const f = h("form", "nc-acct-form");
    f.dataset.calib = a.id;
    f.noValidate = true;
    f.append(h("h4", "nc-label", S.calibTitle), h("small", "nc-acct-sub", S.calibHint));
    const row = calibOf(a.id);
    const amt = textInput(`ca-${a.id}`, "amt", drafts.get(`calib:${a.id}:amt`) ?? "", { type: "number", step: "0.01", min: "0" } as Partial<HTMLInputElement>);
    const date = textInput(`cd-${a.id}`, "date", drafts.get(`calib:${a.id}:date`) ?? "", { type: "date" } as Partial<HTMLInputElement>);
    amt.dataset.draft = `calib:${a.id}:amt`;
    date.dataset.draft = `calib:${a.id}:date`;
    f.append(field(S.calibAmount, amt, amt.id), field(S.effectiveFrom, date, date.id));
    f.append(h("p", "nc-acct-note", row ? fmt(S.calibFactor, { factor: row.factor, from: row.effectiveFrom }) : S.calibNone));
    const err = h("small", "nc-field-error ag-acct-err", formErr.get(`calib:${a.id}`) ?? "");
    err.setAttribute("role", "alert");
    const save = h("button", "nc-btn", S.save);
    save.type = "submit";
    save.dataset.size = "sm";
    save.dataset.variant = "primary";
    const clear = btn(S.clear, { cl: "calib", id: a.id });
    clear.disabled = !row;
    const acts = h("div", "nc-acct-row");
    acts.append(save, clear);
    f.append(err, acts);
    return f;
  }

  function otherForm(a: AgentAccount): HTMLElement {
    const f = h("form", "nc-acct-form");
    f.dataset.other = a.id;
    f.noValidate = true;
    f.append(h("h4", "nc-label", S.otherTitle), h("small", "nc-acct-sub", S.otherHint));
    const row = otherOf(a.id);
    const key = (n: string) => `other:${a.id}:${n}`;
    const amt = textInput(`oa-${a.id}`, "amt", drafts.get(key("amt")) ?? "", { type: "number", step: "0.01", min: "0" } as Partial<HTMLInputElement>);
    const cur = textInput(`oc-${a.id}`, "cur", drafts.get(key("cur")) ?? usage?.display.currency ?? "USD", { maxLength: 3 });
    const date = textInput(`od-${a.id}`, "date", drafts.get(key("date")) ?? "", { type: "date" } as Partial<HTMLInputElement>);
    amt.dataset.draft = key("amt");
    cur.dataset.draft = key("cur");
    date.dataset.draft = key("date");
    f.append(field(S.otherAmount, amt, amt.id), field(S.otherCurrency, cur, cur.id), field(S.effectiveFrom, date, date.id));
    f.append(h("p", "nc-acct-note", row ? fmt(S.otherInForce, { amount: row.amount, currency: row.currency, from: row.effectiveFrom }) : S.otherNone));
    const err = h("small", "nc-field-error ag-acct-err", formErr.get(`other:${a.id}`) ?? "");
    err.setAttribute("role", "alert");
    const save = h("button", "nc-btn", S.save);
    save.type = "submit";
    save.dataset.size = "sm";
    save.dataset.variant = "primary";
    const clear = btn(S.clear, { cl: "other", id: a.id });
    clear.disabled = !row;
    const acts = h("div", "nc-acct-row");
    acts.append(save, clear);
    f.append(err, acts);
    return f;
  }

  function card(a: AgentAccount): HTMLElement {
    const art = h("article", "nc-acct");
    art.dataset.acct = a.id;
    art.setAttribute("aria-label", fmt(S.cardLabel, { label: a.label }));
    const head = h("header", "nc-acct-head");
    head.append(h("b", undefined, a.label), h("small", "nc-acct-sub", a.id));
    if (a.isDefault) head.append(badge(S.defaultMark, "quiet"));
    if (a.id === active) head.append(badge(S.activeMark, "live"));
    if (a.email === null) head.append(badge(a.pending ? S.pendingMark : S.notLoggedInMark, "quiet"));
    art.append(head);
    if (a.email === null) art.append(h("p", "nc-acct-note", S.notLoggedInNote));

    const planRow = h("div", "nc-acct-row");
    const planLabel = h("label", "nc-label", S.planKind);
    planLabel.htmlFor = `pk-${a.id}`;
    const wrap = h("span", "nc-input-wrap");
    wrap.dataset.end = "";
    const sel = h("select", "nc-input");
    sel.id = `pk-${a.id}`;
    sel.dataset.plan = a.id;
    const det = detectedKind(a.id);
    const saved = prefs[a.id]?.planKind;
    const opts: [string, string][] = [["", det ? fmt(S.planAuto, { kind: PLAN_LABEL[det] }) : S.planAutoUnknown], ...(Object.entries(PLAN_LABEL) as [string, string][])];
    for (const [v, l] of opts) {
      const o = h("option", undefined, l);
      o.value = v;
      o.selected = v === (saved ?? "");
      sel.append(o);
    }
    wrap.append(sel);
    planRow.append(planLabel, wrap);
    art.append(planRow);

    const slRow = h("div", "nc-acct-row");
    slRow.dataset.sl = a.id;
    art.append(slRow);
    const why = cant.get(a.id);
    const st = why ? "cant" : installed[a.id]?.installed ? "installed" : "not";
    statuslineRow(slRow, {
      state: st,
      why,
      previous: installed[a.id]?.previous ?? "",
      busy,
      onInstall: () => void statusline(a.id, "install"),
      onUninstall: () => void statusline(a.id, "uninstall"),
    });

    const acts = h("div", "nc-acct-row");
    if (a.id !== active) acts.append(btn(S.useForNew, { ac: "activate", id: a.id }, "quiet"));
    if (!a.isDefault) acts.append(btn(S.editShared, { ac: "shared", id: a.id }), btn(S.delete, { ac: "delete", id: a.id }, "danger"));
    art.append(acts);
    if (editing?.id === a.id) art.append(editForm(editing));

    const fold = h("details", "nc-fold");
    fold.dataset.variant = "quiet";
    fold.dataset.fold = a.id;
    fold.open = open.has(a.id);
    fold.append(h("summary", undefined, S.foldSummary), calibForm(a), otherForm(a));
    art.append(fold);
    return art;
  }

  function draw(): void {
    const focused = document.activeElement as HTMLElement | null;
    const keep = focused && root.contains(focused) ? (focused.id ? `#${focused.id}` : null) : null;
    root.replaceChildren();
    root.append(h("h3", "nc-label", S.title));
    const hint = h("small", "nc-setrow-note", S.hint);
    root.append(hint);
    if (state === "loading") {
      const p = h("p", "ag-line", S.loading);
      p.setAttribute("role", "status");
      root.append(p);
    } else if (state === "failed") {
      const box = h("div", "nc-error");
      box.setAttribute("role", "alert");
      box.append(h("div", "nc-error-text", S.loadFailed), btn(S.retry, { ac: "retry" }));
      root.append(box);
    } else {
      const top = h("div", "nc-acct-row");
      const add = btn(S.add, { ac: "add" });
      add.disabled = adding !== null;
      top.append(add);
      root.append(top);
      if (adding) root.append(addForm(adding));
      if (accounts.length === 0) root.append(h("p", "ag-line", S.none));
      for (const a of accounts) root.append(card(a));
    }
    if (keep) root.querySelector<HTMLElement>(keep)?.focus();
  }

  async function statusline(id: string, action: "install" | "uninstall"): Promise<void> {
    if (busy) return;
    busy = true;
    clearErr();
    draw();
    try {
      const r = await d.call(action === "install" ? "statusline.install" : "statusline.uninstall", { account: id });
      if (gone) return;
      if (r.ok) {
        cant.delete(id);
        await refreshStatus();
        d.notify.notice(fmt(action === "install" ? S.statuslineInstalledNotice : S.statuslineRemovedNotice, { label: labelOf(id) }));
      } else {
        const why = CANT[r.error];
        if (why) cant.set(id, why);
        else errBar(fmt(S.statuslineWriteFailed, { label: labelOf(id) }));
      }
    } catch {
      if (!gone) errBar(fmt(S.statuslineWriteFailed, { label: labelOf(id) }));
    } finally {
      busy = false;
      if (!gone) draw();
    }
  }

  function reportShare(id: string, r: Partial<ShareCounts>): void {
    const skipped = r.skipped ?? 0;
    d.notify.notice(fmt(S.linkedNotice, { id, linked: r.linked ?? 0, skipped }) + ((r.skippedDevMode ?? 0) > 0 ? S.needsDevMode : ""));
  }

  async function submitAdd(): Promise<void> {
    const f = adding;
    if (!f || f.busy) return;
    const name = f.name.trim();
    if (!/^[\w.-]+$/.test(name)) {
      f.err = S.errInvalidName;
      draw();
      return;
    }
    f.busy = true;
    f.err = "";
    draw();
    try {
      const r = await d.call("accounts.add", { name, share: [...f.share] });
      if (gone) return;
      if (r.ok) {
        adding = null;
        reportShare(r.id, r);
        await loadAll();
        return;
      }
      f.err = adminError(r.error);
    } catch {
      f.err = S.errFailed;
    }
    f.busy = false;
    if (!gone) draw();
  }

  async function openEdit(id: string): Promise<void> {
    editing = { id, share: null, err: "", busy: false };
    draw();
    const f = editing;
    try {
      const r = await d.call("accounts.edit", { id });
      if (gone || editing !== f) return;
      if (r.ok) f.share = new Set(r.shared ?? []);
      else f.err = adminError(r.error);
    } catch {
      f.err = S.errFailed;
    }
    draw();
  }

  async function applyEdit(): Promise<void> {
    const f = editing;
    if (!f?.share || f.busy) return;
    f.busy = true;
    f.err = "";
    draw();
    try {
      const r = await d.call("accounts.edit", { id: f.id, share: [...f.share] });
      if (gone) return;
      if (r.ok) {
        editing = null;
        reportShare(f.id, r);
        draw();
        return;
      }
      f.err = adminError(r.error);
    } catch {
      f.err = S.errFailed;
    }
    f.busy = false;
    if (!gone) draw();
  }

  async function remove(id: string): Promise<void> {
    const a = accounts.find((x) => x.id === id);
    if (!a || a.isDefault) return;
    const res = await d.ask.confirm({ title: fmt(S.deleteTitle, { folder: a.id }), message: S.deleteMessage, ok: S.deleteOk, danger: true });
    if (!res.ok || gone) return;
    clearErr();
    try {
      const r = await d.call("accounts.delete", { id });
      if (gone) return;
      if (r.ok) {
        if (editing?.id === id) editing = null;
        d.notify.notice(fmt(S.deleted, { folder: a.id }));
        await loadAll();
      } else errBar(adminError(r.error));
    } catch {
      if (!gone) errBar(S.errFailed);
    }
  }

  async function setPlan(id: string, value: string): Promise<void> {
    const next: AccountPrefsMap = structuredClone(prefs);
    const entry = { ...(next[id] ?? {}) };
    if (value === "") delete entry.planKind;
    else entry.planKind = value as PlanKind;
    if (Object.keys(entry).length === 0) delete next[id];
    else next[id] = entry;
    clearErr();
    try {
      const r = await d.call("accounts.prefs.put", next);
      if (gone) return;
      if (r.ok) prefs = r.prefs;
      else errBar(S.saveFailed);
    } catch {
      if (!gone) errBar(S.saveFailed);
    }
    draw();
  }

  async function activate(id: string): Promise<void> {
    const a = accounts.find((x) => x.id === id);
    if (!a) return;
    clearErr();
    try {
      const r = await d.call("accounts.setActive", { dir: a.dir });
      if (gone) return;
      if (r.ok) {
        active = id;
        d.notify.notice(fmt(S.newSessionsAs, { label: a.label }));
      } else errBar(S.saveFailed);
    } catch {
      if (!gone) errBar(S.saveFailed);
    }
    draw();
  }

  async function clearRow(kind: string, id: string): Promise<void> {
    try {
      await d.call(kind === "calib" ? "calibration.clear" : "otherUsage.clear", { account: id });
    } catch {
      if (!gone) errBar(S.saveFailed);
    }
  }

  const val = (f: HTMLFormElement, name: string) => (f.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? "").trim();

  async function submitForm(f: HTMLFormElement): Promise<void> {
    const calib = f.dataset.calib !== undefined;
    const id = (calib ? f.dataset.calib : f.dataset.other)!;
    const ek = `${calib ? "calib" : "other"}:${id}`;
    const amount = Number(val(f, "amt"));
    const date = val(f, "date");
    const fail = (m: string) => {
      formErr.set(ek, m);
      draw();
    };
    if (!(amount > 0)) return fail(S.calibAmountError);
    if (!date) return fail(S.calibDateError);
    formErr.delete(ek);
    clearErr();
    try {
      if (calib) {
        const r = await d.call("calibration.put", { account: id, actual: amount, effectiveFrom: date });
        if (gone) return;
        if (!r.ok) return fail(r.error === "noUsage" ? S.calibNoUsage : S.calibAmountError);
        d.notify.notice(S.calibApplied);
      } else {
        const cur = val(f, "cur").toUpperCase();
        if (!/^[A-Z]{3}$/.test(cur)) return fail(S.otherCurrencyError);
        const r = await d.call("otherUsage.put", { account: id, amount, currency: cur, effectiveFrom: date });
        if (gone) return;
        if (!r.ok) return fail(S.otherCurrencyError);
        d.notify.notice(S.otherApplied);
      }
    } catch {
      if (!gone) return fail(S.saveFailed);
    }
    for (const k of [...drafts.keys()]) if (k.startsWith(`${calib ? "calib" : "other"}:${id}:`)) drafts.delete(k);
    draw();
  }

  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const cl = t.closest<HTMLElement>("[data-cl]");
    if (cl) {
      void clearRow(cl.dataset.cl!, cl.dataset.id!);
      return;
    }
    const b = t.closest<HTMLElement>("[data-ac]");
    if (!b) return;
    const id = b.dataset.id ?? "";
    switch (b.dataset.ac) {
      case "retry":
        state = "loading";
        draw();
        void loadAll();
        break;
      case "add":
        adding = { name: "", share: new Set(DEFAULT_SHARE), err: "", busy: false };
        draw();
        root.querySelector<HTMLElement>("#aa-name")?.focus();
        break;
      case "add-cancel":
        adding = null;
        draw();
        break;
      case "shared":
        void openEdit(id);
        break;
      case "edit-cancel":
        editing = null;
        draw();
        break;
      case "edit-apply":
        void applyEdit();
        break;
      case "delete":
        void remove(id);
        break;
      case "activate":
        void activate(id);
        break;
    }
  });

  root.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t instanceof HTMLSelectElement && t.dataset.plan) {
      void setPlan(t.dataset.plan, t.value);
      return;
    }
    const sh = (t as HTMLElement).dataset.sh;
    if (sh) {
      const share = (t as HTMLElement).dataset.scope === "add" ? adding?.share : editing?.share;
      if (!share) return;
      if ((t as HTMLInputElement).checked) share.add(sh);
      else share.delete(sh);
      draw();
    }
  });

  root.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    const key = t.dataset?.draft;
    if (!key) return;
    if (key === "add-name") {
      if (adding) adding.name = t.value;
      return;
    }
    drafts.set(key, t.value);
  });

  root.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    if (f.dataset.form === "add") void submitAdd();
    else if (f.dataset.calib !== undefined || f.dataset.other !== undefined) void submitForm(f);
  });

  root.addEventListener(
    "toggle",
    (e) => {
      const t = e.target as HTMLDetailsElement;
      const id = t.dataset?.fold;
      if (!id) return;
      if (t.open) open.add(id);
      else open.delete(id);
    },
    true,
  );

  const unsubs = [
    d.onTopic("agents.usage", (data) => {
      usage = data as AgentsUsage;
      if (state === "ok" && !gone) draw();
    }),
    d.onTopic("agents.accountPrefs", (data) => {
      prefs = (data ?? {}) as AccountPrefsMap;
      if (state === "ok" && !gone) draw();
    }),
  ];

  draw();
  void loadAll();

  return () => {
    gone = true;
    for (const u of unsubs) u();
    root.remove();
  };
}

/** Registers the Settings page Agents > Accounts: the account cards, with the `agents.accounts.*` switches as schema rows. */
export function registerAccountsSettings(): () => void {
  return registerSettingsPage({
    id: PAGE_ID,
    title: S.title,
    parent: "agents",
    keys: ["agents.accounts.showAllSessions", "agents.accounts.shareProjects", "agents.accounts.showOwner"],
    mount: (el) => mountAccountsPage(el),
  });
}
