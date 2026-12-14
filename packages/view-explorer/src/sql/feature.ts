/** The SQL runner of a `.sql` text tab (data-ui.md L14-31): connection and Run in the toolbar, results in the bottom slot. */
import { EditorView } from "@codemirror/view";
import { copyText } from "@kedalion/nocturne/clipboard-copy.js";
import "@kedalion/nocturne/data-table.js";
import { sortRows } from "@kedalion/nocturne/data-table.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { destructiveStatements } from "../../../lex/src/destructive";
import { resolveMarkers, sqlMarkers, sqlParams } from "../../../lex/src/markers";
import { splitStatements, statementAt } from "../../../lex/src/statements";
import { go } from "../../../ui/src/core/router";
import { baseName } from "../actions/paths";
import { sqlStrings as S } from "../strings/sql";
import { stepsStrings as T } from "../strings/steps";
import type { TextContext, TextFeature, TextFeatureHandle } from "../text/seams";
import type { ExplorerState } from "../types";
import { type SqlClient, sqlClient, type SqlConnection } from "./client";
import { EXPORT_ROWS, formatCopy, formatExport } from "./copy";
import { formatView, registerSqlEditor, sqlFormatOptions } from "./editor";
import { cellDisplay, sqlSettings } from "./format";
import { askParams } from "./params";
import { type PlanRow, planText, planView } from "./plan";
import { lineOf, lineStarts } from "./problems";
import { createSqlRunner, type SqlRunner, type Transaction } from "./runner";
import { analyse, type Analysis, mountSteps, type StepsMemory, stepsMemory, type StepsTab } from "./steps";
import "./sql.css";

export interface SqlFeatureOptions {
  client?: SqlClient;
  copy?(text: string): Promise<boolean>;
  /** The `{n}` values of a run; undefined cancels it. Without it the value dialog asks. */
  params?(tabId: string, text: string): Promise<Record<number, string> | undefined>;
}

interface Peer {
  runner: SqlRunner;
}

interface Table extends HTMLElement {
  key: (row: Row) => number;
  columns: object[];
  rows: Row[];
  selection: number[];
}
type Row = { id: number; cells: unknown[] };

const MANAGE = "::manage";
/** How long typing rests before the SQL is analysed again. */
const ANALYSE_AFTER = 200;

export function createSqlFeature(state: ExplorerState, options: SqlFeatureOptions = {}): TextFeature {
  const client = options.client ?? sqlClient;
  registerSqlEditor(state.deps.setting);
  const peers = new Set<Peer>();
  /** Parameter values and Steps state per tab, kept over a remount. */
  const memories = new Map<string, StepsMemory>();
  return {
    id: "sql",
    matches: (file) => file.language === "sql",
    mount(ctx) {
      let memory = memories.get(ctx.tabId);
      if (!memory) memories.set(ctx.tabId, (memory = stepsMemory()));
      return mountSql(state, ctx, client, peers, memory, options);
    },
  };
}

function age(status: Transaction | undefined, now: number): string {
  if (status?.since === undefined) return "";
  const s = Math.max(0, Math.floor((now - status.since) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function mountSql(state: ExplorerState, ctx: TextContext, client: SqlClient, peers: Set<Peer>, memory: StepsMemory, options: SqlFeatureOptions): TextFeatureHandle {
  const { deps, ui, projects, names } = state;
  const { buffer, editor, tabId, bottom } = ctx;
  const doc = bottom.el.ownerDocument;
  const settings = () => sqlSettings(deps.setting);
  const copyOut = options.copy ?? copyText;

  let connections: SqlConnection[] = [];
  /** The connection of a tab without a project. */
  let own = "";
  let shown = false;
  let destroyed = false;
  let sort: { column: string; dir: string } | null = null;
  let tick: ReturnType<typeof setInterval> | undefined;

  const select = doc.createElement("select");
  select.className = "nc-input ex-sql-conn";
  select.setAttribute("aria-label", S.connection);

  const root = doc.createElement("div");
  root.className = "ex-sql";
  root.innerHTML = `<div class="ex-sql-bar" role="toolbar" aria-label="${S.results}"></div>
    <p class="ex-sql-error" role="alert" hidden></p>
    <div class="ex-sql-held" hidden></div>
    <div class="ex-sql-body"><div class="ex-sql-result"><nc-data-table label="${S.results}" hidden></nc-data-table><div class="ex-sql-plan" hidden></div></div>
    <ol class="ex-sql-log" role="log" aria-label="${S.log}"></ol></div>`;
  bottom.el.append(root);
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const table = $<Table>("nc-data-table");
  table.key = (row) => row.id;

  const runner = createSqlRunner({
    client,
    settings,
    now: deps.now,
    onChange: () => draw(),
    onSettled(connection) {
      for (const peer of peers) {
        if (peer.runner !== runner && peer.runner.state.connection?.id === connection) void peer.runner.refreshStatus();
      }
    },
  });
  const peer: Peer = { runner };
  peers.add(peer);
  const run = runner.state;

  // --- connection -----------------------------------------------------------------------------

  const project = () => buffer.ref.get()?.project;
  const chosen = () => {
    const p = project();
    return p === undefined ? own : (ui.state.get().connections[p] ?? "");
  };

  function sync(): void {
    runner.setConnection(connections.find((c) => c.id === chosen()));
    render(
      select,
      html`<option value="">${S.pickConnection}</option>${connections.map((c) => html`<option value="${c.id}">${c.name}</option>`)}<option value="${MANAGE}">${S.manage}</option>`,
    );
    select.value = run.connection?.id ?? "";
    draw();
  }

  let listed = "";
  async function load(): Promise<void> {
    const next = await client.connections().catch(() => connections);
    if (destroyed || listed === (listed = JSON.stringify(next.map((c) => [c.id, c.name])))) return;
    connections = next;
    sync();
  }

  function pick(id: string): void {
    if (id === MANAGE) {
      select.value = run.connection?.id ?? "";
      return go("settings", { page: "data" });
    }
    const p = project();
    if (p === undefined) {
      own = id;
      return sync();
    }
    const next = { ...ui.state.get().connections };
    if (id) next[p] = id;
    else delete next[p];
    ui.patch({ connections: next });
    sync();
  }

  // --- running --------------------------------------------------------------------------------

  /** Results and Steps share the bottom slot. */
  function layout(): void {
    root.hidden = memory.open || !shown;
    steps.el.hidden = !memory.open;
    bottom.open(shown || memory.open);
  }

  /** The results; a run closes Steps. */
  function show(on: boolean): void {
    shown = on;
    if (on) memory.open = false;
    layout();
    if (on) ctx.refresh();
  }

  // --- steps ----------------------------------------------------------------------------------

  let analysed: Analysis | undefined;
  function analysis(): Analysis {
    const text = editor.getValue();
    if (analysed?.text !== text) analysed = analyse(text);
    return analysed;
  }

  const cursorOffset = () => {
    const { ranges, main } = editor.scrollState();
    return ranges[main]?.[1] ?? 0;
  };

  function drawSteps(at = cursorOffset()): void {
    if (memory.open) steps.update(analysis(), at);
  }

  function openSteps(on: boolean, tab?: StepsTab): void {
    memory.open = on;
    layout();
    if (tab) steps.select(tab);
    drawSteps();
    ctx.refresh();
  }

  const steps = mountSteps(doc, {
    memory,
    onClose: () => openSteps(false),
    onJump(from) {
      const starts = lineStarts(editor.getValue());
      const line = lineOf(starts, from);
      editor.reveal(line, from - starts[line - 1]! + 1);
      drawSteps(from);
    },
  });
  bottom.el.append(steps.el);

  let pause: ReturnType<typeof setTimeout> | undefined;
  function edited(): void {
    clearTimeout(pause);
    pause = setTimeout(() => {
      const before = analysed?.problems.length;
      analysis();
      drawSteps();
      if (analysed!.problems.length !== before) ctx.refresh();
    }, ANALYSE_AFTER);
  }

  /** The selection, else the statement at the cursor. */
  function currentText(): string {
    const value = editor.getValue();
    const { ranges, main } = editor.scrollState();
    const [anchor, head] = ranges[main] ?? [0, 0];
    if (anchor !== head) return value.slice(Math.min(anchor!, head!), Math.max(anchor!, head!));
    return statementAt(value, head!)?.text ?? "";
  }

  const closed = new AbortController();
  let asking = false;

  /** Markers and `{n}` first; undefined when cancelled or refused. */
  async function resolve(text: string): Promise<string | undefined> {
    const params = sqlParams(text);
    if (!params.length && !sqlMarkers(text).length) return text;
    let values: Record<number, string> | undefined = memory.values;
    if (params.length) {
      if (asking) return undefined;
      asking = true;
      values = await (options.params ? options.params(tabId, text) : askParams(doc, params, memory.values, closed.signal));
      asking = false;
      if (values) Object.assign(memory.values, values);
      drawSteps();
    }
    if (!values || destroyed) return undefined;
    const out = resolveMarkers(text, values);
    if (out.error === undefined) return out.sql;
    show(true);
    runner.log(out.error, "err");
    return undefined;
  }

  const blocked = () => !run.connection || run.running || run.explaining;

  async function start(all: boolean): Promise<void> {
    if (blocked()) return;
    const connection = run.connection!.id;
    const text = await resolve(all ? editor.getValue() : currentText());
    if (text === undefined || blocked() || run.connection?.id !== connection) return;
    const statements = all ? splitStatements(text) : text.trim() ? [text] : [];
    if (!statements.length) return;
    const risky = settings().confirmDestructive ? statements.flatMap(destructiveStatements) : [];
    if (risky.length) {
      const body = `${S.destructiveBody}\n${risky.map((s) => s.trim()).join("\n")}`.slice(0, 600);
      const answer = await deps.ask.confirm({ title: S.destructiveTitle, message: body, ok: S.run, danger: true });
      if (!answer.ok || destroyed || run.connection?.id !== connection) return;
    }
    show(true);
    await runner.run(statements);
  }

  async function explain(): Promise<void> {
    if (blocked()) return;
    const text = await resolve(currentText());
    if (!text?.trim() || blocked()) return;
    show(true);
    await runner.explain(text);
  }

  /** Of the XML query view's editor when it shows, else of the tab's own. */
  function format(): void {
    const el = (tabRoot.querySelector(".ex-xml:not([hidden])") ?? tabRoot).querySelector<HTMLElement>(".cm-editor");
    const view = el && EditorView.findFromDOM(el);
    if (view) formatView(view, sqlFormatOptions(deps.setting));
  }

  // --- results --------------------------------------------------------------------------------

  function ordered(): unknown[][] {
    const at = sort ? Number(sort.column) : -1;
    return at < 0 ? run.rows : (sortRows(run.rows, (r: unknown[]) => r[at], sort!.dir) as unknown[][]);
  }

  const planRows = () => (run.plan?.rows ?? []) as unknown as PlanRow[];

  async function copy(): Promise<void> {
    if (run.plan) {
      if (!planRows().length) return;
      if (await copyOut(planText(planRows()))) runner.log(T.planCopied, "ok");
      else runner.log(S.copyFailed, "err");
      return;
    }
    if (!run.columns || !run.rows.length) return;
    const selected = new Set(table.selection);
    // Selection keys are positions in the received rows; the copy follows the shown order.
    const picked = selected.size ? new Set(run.rows.filter((_, i) => selected.has(i))) : undefined;
    const rows = picked ? ordered().filter((r) => picked.has(r)) : ordered();
    const { copyFormat, results } = settings();
    const ok = await copyOut(formatCopy(copyFormat, run.columns, rows, results, run.sql));
    if (ok) runner.log(S.copied(rows.length), "ok");
    else runner.log(S.copyFailed, "err");
  }

  async function exportRows(format: "csv" | "json"): Promise<void> {
    const { columns, rows, truncated } = run;
    if (!columns) return;
    const ref = buffer.ref.get();
    const folder = ref && projects.get(ref.project)?.path;
    const target = await deps.ask.file({
      mode: "save",
      purpose: "file-export",
      name: `${ref ? baseName(ref.path).replace(/(?!^)\.[^.]*$/, "") : "rows"}.${format}`,
      ...(folder ? { start: folder } : {}),
      filters: [{ label: format.toUpperCase(), extensions: [format] }],
    });
    if (target === undefined) return;
    try {
      const reply = await deps.call("files.saveNew", { text: formatExport(format, columns, rows), encoding: "utf8", eol: "LF", target });
      const saved = projects.locate(reply.path);
      if (saved) names.invalidate(saved.project);
      deps.notify.notice(S.exported(Math.min(rows.length, EXPORT_ROWS), reply.path, truncated || rows.length > EXPORT_ROWS));
    } catch (error) {
      deps.notify.errorBar("explorer.sql.export", S.exportFailed(error instanceof Error ? error.message : String(error)));
    }
  }

  async function disconnect(): Promise<void> {
    if (run.status?.pending) {
      const answer = await deps.ask.confirm({ title: S.disconnectTitle, message: S.disconnectBody, ok: S.disconnect, danger: true });
      if (!answer.ok || destroyed) return;
    }
    await runner.disconnect();
  }

  // --- drawing --------------------------------------------------------------------------------

  const button = (act: string, label: string, disabled = false) =>
    html`<button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-sql="${act}" ${disabled ? "disabled" : ""}>${label}</button>`;

  let bar = "";
  let held = "";
  let lines: unknown;
  let result = -1;
  let count = -1;
  let plan: unknown;

  function draw(): void {
    if (destroyed) return;
    // A pending transaction opens the results of every SQL tab on its connection.
    if ((run.status?.pending && !shown) || (run.heldStatus?.pending && !shown)) {
      shown = true;
      layout();
    }

    const hasRows = !!run.columns && !run.plan;
    const busy = run.running || run.explaining;
    const pending = !!run.status?.pending;
    const view = html`<span class="ex-sql-name">${run.connection?.name ?? S.pickConnection}</span
      >${pending ? html`<span class="nc-badge nc-tone-warn" data-age></span>` : ""}<span class="ex-grow"></span
      >${run.running ? button("cancel", S.cancel) : ""}${button("copy", table.selection?.length ? S.copySelected : S.copy, run.plan ? !run.plan.rows.length : !run.rows.length)}${button("csv", S.exportCsv, !hasRows || run.running)}${button("json", S.exportJson, !hasRows || run.running)}${button("commit", S.commit, !pending || busy)}${button("rollback", S.rollback, !pending || busy)}${button("disconnect", S.disconnect, !run.status?.connected)}${button("close", S.close)}`;
    if (bar !== (bar = String(view))) render($(".ex-sql-bar"), view);

    const heldView = run.held
      ? html`<span data-held></span>${button("held-commit", S.commit)}${button("held-rollback", S.rollback)}`
      : html``;
    $(".ex-sql-held").hidden = !run.held;
    if (held !== (held = String(heldView))) render($(".ex-sql-held"), heldView);
    drawAge();
    const timed = pending || !!run.heldStatus?.pending;
    if (timed) tick ??= setInterval(drawAge, 1000);
    else {
      clearInterval(tick);
      tick = undefined;
    }

    $(".ex-sql-error").hidden = !run.error;
    $(".ex-sql-error").textContent = run.error ?? "";

    table.hidden = !hasRows;
    $(".ex-sql-plan").hidden = !run.plan;
    if (plan !== run.plan) {
      plan = run.plan;
      render($(".ex-sql-plan"), run.plan ? planView(planRows()) : html``);
    }
    if (run.columns && result !== run.result) {
      sort = null;
      count = -1;
      const { results } = settings();
      table.setAttribute("null-text", results.nullText);
      table.columns = run.columns.map((c, i) => ({
        id: String(i),
        label: c.name,
        width: c.kind === "number" ? 120 : 160,
        align: c.kind === "number" ? "right" : "left",
        value: (r: Row) => r.cells[i],
        format: (v: unknown) => cellDisplay(v, c, results),
      }));
    }
    result = run.result;
    // Every 10,000 rows while streaming, then the rest.
    const next = run.running ? run.rows.length - (run.rows.length % 10_000) : run.rows.length;
    if (run.columns && count !== next) {
      count = next;
      table.rows = run.rows.slice(0, next).map((cells, id) => ({ id, cells }));
    }

    if (lines !== run.lines) {
      lines = run.lines;
      const log = $(".ex-sql-log");
      render(log, html`${run.lines.map((l) => html`<li data-tone="${l.tone}">${l.text}</li>`)}`);
      log.scrollTop = log.scrollHeight;
    }
    ctx.refresh();
  }

  function drawAge(): void {
    const at = root.querySelector("[data-age]");
    if (at) at.textContent = S.pending(age(run.status, deps.now()));
    const other = root.querySelector("[data-held]");
    if (other && run.held) other.textContent = S.pendingOn(run.held.name, age(run.heldStatus, deps.now()));
  }

  // --- events ---------------------------------------------------------------------------------

  const acts: Record<string, () => unknown> = {
    cancel: runner.cancel,
    copy,
    csv: () => exportRows("csv"),
    json: () => exportRows("json"),
    commit: () => runner.commit(),
    rollback: () => runner.rollback(),
    "held-commit": () => runner.commit(run.held?.id),
    "held-rollback": () => runner.rollback(run.held?.id),
    disconnect,
    close() {
      runner.cancel();
      show(false);
    },
  };
  root.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>("button[data-sql]")?.dataset.sql;
    if (id) void acts[id]!();
  });
  root.addEventListener("nc-sort", (e) => (sort = (e as CustomEvent<typeof sort>).detail));
  root.addEventListener("nc-select", () => draw());
  // Before the table's own copy, which knows one format only.
  table.addEventListener(
    "keydown",
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "c") return;
      e.preventDefault();
      e.stopPropagation();
      void copy();
    },
    true,
  );
  select.addEventListener("change", () => pick(select.value));
  select.addEventListener("focus", () => void load());

  const onCursor = (e: Event) => {
    if (memory.open && (e.target as Element).closest(".cm-editor")) drawSteps();
  };

  // Before the editor's own keys.
  const tabRoot = bottom.el.closest<HTMLElement>(".ex-text") ?? bottom.el.parentElement!;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.altKey || !(e.target as Element).closest(".cm-editor")) return;
    e.preventDefault();
    e.stopPropagation();
    void start(e.shiftKey);
  };
  tabRoot.addEventListener("keydown", onKey, true);
  tabRoot.addEventListener("keyup", onCursor);
  tabRoot.addEventListener("pointerup", onCursor);
  const onFocus = () => void runner.refreshStatus();
  doc.defaultView!.addEventListener("focus", onFocus);

  const offs = [ui.state.subscribe(sync), buffer.ref.subscribe(sync), buffer.text.subscribe(edited)];
  analysis();
  sync();
  if (memory.open) openSteps(true);
  void load();

  return {
    controls: select,
    actions() {
      const off = blocked();
      const why = run.connection ? undefined : S.noConnection;
      return [
        { id: "sql.run", label: S.run, icon: "play", primary: true, title: why ?? S.runHint, disabled: off, run: () => void start(false) },
        { id: "sql.runAll", label: S.runAll, title: why ?? S.runAllHint, disabled: off, run: () => void start(true) },
        { id: "sql.explain", label: S.explain, title: why ?? S.explainHint, disabled: off, run: () => void explain() },
        { id: "sql.format", label: S.format, title: S.formatHint, run: format },
        { id: "sql.steps", label: T.steps, title: T.stepsHint, pressed: memory.open, run: () => openSteps(!memory.open) },
        { id: "sql.problems", label: T.problems(analysed?.problems.length ?? 0), title: T.problemsHint, run: () => openSteps(true, "problems") },
      ];
    },
    destroy() {
      destroyed = true;
      closed.abort();
      clearTimeout(pause);
      tabRoot.removeEventListener("keyup", onCursor);
      tabRoot.removeEventListener("pointerup", onCursor);
      for (const off of offs) off();
      clearInterval(tick);
      tabRoot.removeEventListener("keydown", onKey, true);
      doc.defaultView!.removeEventListener("focus", onFocus);
      peers.delete(peer);
      runner.dispose();
      for (const [connection, status] of [[run.connection, run.status], [run.held, run.heldStatus]] as const) {
        if (!connection || !status?.pending) continue;
        if (![...peers].some((p) => p.runner.state.connection?.id === connection.id)) deps.notify.notice(S.stillPending(connection.name));
      }
      root.remove();
      steps.el.remove();
      select.remove();
    },
  };
}
