/** The panel of a `.curl` text tab (data-ui.md L100-117): Run in the toolbar, the response and the requests in the bottom slot. */
import type { EditorView } from "@codemirror/view";
import { copyText } from "@kedalion/nocturne/clipboard-copy.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { curlAt, curlCommands, type CurlCommand } from "../../../lex/src/http/curl-file";
import { draftToSpec } from "../../../lex/src/http/draft";
import { parseCurl } from "../../../lex/src/http/parse-curl";
import { saveSetting } from "../../../ui/src/core/config";
import { go } from "../../../ui/src/core/router";
import { effect } from "../../../ui/src/core/signal";
import { explorerCurlStrings as S } from "@kedalion/strings";
import type { TextContext, TextFeature, TextFeatureHandle } from "../text/seams";
import type { ExplorerState } from "../types";
import { type CurlClient, curlClient, type CurlEnvironment, type CurlResponse } from "./client";
import { refreshVariables, registerCurlEditor } from "./editor";
import { mountResponse, type ResponseMemory } from "./response";
import { mountSide, type SideMemory } from "./side";
import "./curl.css";

export interface CurlFeatureOptions {
  client?: CurlClient;
  copy?(text: string): Promise<boolean>;
  setSetting?(key: string, value: unknown): void;
}

interface Memory {
  response: ResponseMemory & { open: boolean };
  side: SideMemory & { open: boolean };
}

/** What the editor extensions reach in a mounted panel. */
interface Controller {
  moved(textChanged: boolean): void;
  run(all: boolean): void;
}

interface Shared {
  views: Map<string, EditorView>;
  panels: Map<string, Controller>;
  environments: CurlEnvironment[];
  /** The environment id picked, or `""`. */
  picked: string;
}

const MANAGE = "::manage";
/** How long typing rests before the panel reads the file again. */
const REDRAW_AFTER = 200;

const setEnvironmentSetting = (key: string, value: unknown) => {
  const dot = key.indexOf(".");
  void saveSetting({ [key.slice(0, dot)]: { [key.slice(dot + 1)]: value } });
};

export function createCurlFeature(state: ExplorerState, options: CurlFeatureOptions = {}): TextFeature {
  const shared: Shared = {
    views: new Map(),
    panels: new Map(),
    environments: [],
    picked: state.deps.setting<string | undefined>("explorer.curlEnvironment") ?? "",
  };
  const memories = new Map<string, Memory>();
  const vars = () => shared.environments.find((e) => e.id === shared.picked)?.vars ?? [];
  registerCurlEditor({
    vars,
    attach: (tabId, view) => void (view ? shared.views.set(tabId, view) : shared.views.delete(tabId)),
    moved: (tabId, textChanged) => shared.panels.get(tabId)?.moved(textChanged),
    run: (tabId, all) => shared.panels.get(tabId)?.run(all),
  });
  return {
    id: "curl",
    matches: (file) => file.language === "curl",
    mount(ctx) {
      let memory = memories.get(ctx.tabId);
      if (!memory) {
        memory = {
          response: { open: false, warnings: [], view: "live", tab: "body", raw: false },
          side: { open: true, tab: "requests", filter: "", closed: new Set() },
        };
        memories.set(ctx.tabId, memory);
      }
      return mountCurl(state, ctx, shared, memory, options);
    },
  };
}

function mountCurl(state: ExplorerState, ctx: TextContext, shared: Shared, memory: Memory, options: CurlFeatureOptions): TextFeatureHandle {
  const { deps } = state;
  const { buffer, editor, tabId, bottom } = ctx;
  const client = options.client ?? curlClient;
  const copyOut = options.copy ?? copyText;
  const setSetting = options.setSetting ?? setEnvironmentSetting;
  const doc = bottom.el.ownerDocument;
  const { response, side } = memory;

  const root = doc.createElement("div");
  root.className = "ex-curl";
  root.innerHTML = `<section class="ex-curl-response"></section><aside class="ex-curl-side" aria-label="${S.panel}"></aside>`;
  bottom.el.append(root);
  const responseEl = root.querySelector<HTMLElement>(".ex-curl-response")!;
  const sideEl = root.querySelector<HTMLElement>(".ex-curl-side")!;

  const select = doc.createElement("select");
  select.className = "nc-input ex-curl-env";
  select.setAttribute("aria-label", S.environment);

  let abort: AbortController | undefined;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let atCommand: number | undefined;

  const environment = () => shared.environments.find((e) => e.id === shared.picked);
  const cursor = () => shared.views.get(tabId)?.state.selection.main.head ?? 0;
  const copy = async (text: string) => deps.notify.notice((await copyOut(text)) ? S.copied : S.copyFailed);

  const panel = mountResponse(responseEl, {
    state,
    tabId,
    memory: response,
    sending: () => !!abort,
    cancel,
    save: (r) => void save(r),
    copy: (text) => void copy(text),
    close() {
      response.open = false;
      draw();
    },
  });
  const requests = mountSide(sideEl, {
    memory: side,
    text: () => buffer.text.get(),
    cursor,
    vars: () => environment()?.vars ?? [],
    envName: () => environment()?.name,
    readOnly: () => !!buffer.meta.get()?.truncated,
    jump: (line) => editor.reveal(line),
    run: () => void run(false),
    write(from, to, insert) {
      shared.views.get(tabId)?.dispatch({ changes: { from, to, insert } });
    },
    copy: (text) => void copy(text),
    close() {
      side.open = false;
      draw();
    },
  });

  function draw(): void {
    if (destroyed) return;
    responseEl.hidden = !response.open;
    sideEl.hidden = !side.open;
    bottom.open(response.open || side.open);
    if (response.open) panel.draw();
    if (side.open) requests.draw();
    ctx.refresh();
  }

  // --- environments ---------------------------------------------------------------------------

  function drawSelect(): void {
    render(
      select,
      html`<option value="">${shared.environments.length ? S.noEnvironment : S.noEnvironments}</option>${shared.environments.map(
        (e) => html`<option value="${e.id}">${e.name}</option>`,
      )}<option value="${MANAGE}">${S.manage}</option>`,
    );
    select.value = environment()?.id ?? "";
  }

  function environmentChanged(): void {
    drawSelect();
    const view = shared.views.get(tabId);
    if (view) refreshVariables(view);
    draw();
  }

  async function load(): Promise<void> {
    const next = await client.environments().catch(() => shared.environments);
    if (destroyed) return;
    shared.environments = next;
    environmentChanged();
  }

  select.addEventListener("change", () => {
    if (select.value === MANAGE) {
      select.value = environment()?.id ?? "";
      return go("settings", { page: "data" });
    }
    shared.picked = select.value;
    setSetting("explorer.curlEnvironment", shared.picked);
    environmentChanged();
  });

  // --- run ------------------------------------------------------------------------------------

  function pick(all: boolean): CurlCommand[] {
    const text = buffer.text.get();
    if (all) return curlCommands(text);
    const selection = shared.views.get(tabId)?.state.selection.main;
    if (selection && !selection.empty) return curlCommands(text).filter((c) => c.from < selection.to && c.to > selection.from);
    const at = curlAt(text, cursor()) ?? curlCommands(text)[0];
    return at ? [at] : [];
  }

  async function run(all: boolean): Promise<void> {
    if (abort) return;
    const commands = pick(all);
    const controller = new AbortController();
    abort = controller;
    Object.assign(response, { open: true, error: undefined, response: undefined, warnings: [], view: response.baseline ? response.view : "live" });
    draw();
    try {
      if (!commands.length) response.error = S.notCurl;
      for (const command of commands) {
        let parsed;
        try {
          parsed = parseCurl(command.text);
        } catch {
          response.error = S.notCurl;
          break;
        }
        for (const warning of parsed.warnings) {
          const at = warning.indexOf(":");
          const code = warning.slice(0, at);
          response.warnings.push(S.warnings[code]?.(warning.slice(at + 1)) ?? warning);
        }
        const result = await client.send({ request: draftToSpec(parsed.draft, parsed.auth), environment: environment()?.id }, controller.signal);
        if (controller.signal.aborted) return;
        response.response = result;
        draw();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      response.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (abort === controller) {
        abort = undefined;
        draw();
      }
    }
  }

  function cancel(): void {
    abort?.abort();
    abort = undefined;
    draw();
  }

  async function save(result: CurlResponse): Promise<void> {
    const target = await deps.ask.file({ mode: "save", purpose: "rest-response", name: result.fileName, title: S.saveTitle });
    if (target === undefined) return;
    try {
      await client.save(result.id, target);
      deps.notify.notice(S.saved(target));
    } catch (error) {
      response.error = error instanceof Error ? error.message : String(error);
      draw();
    }
  }

  // --- events ---------------------------------------------------------------------------------

  const controller: Controller = {
    run: (all) => void run(all),
    moved(textChanged) {
      if (!side.open) return;
      const at = curlAt(buffer.text.get(), cursor())?.from;
      if (!textChanged && at === atCommand) return;
      atCommand = at;
      clearTimeout(timer);
      // Never inside the editor's own update: a draw may dispatch to it.
      timer = setTimeout(() => requests.draw(), textChanged ? REDRAW_AFTER : 0);
    },
  };
  shared.panels.set(tabId, controller);

  const offTopic = deps.onTopic("environment.changed", () => void load());
  // A reload replaces the text without an editor change the extensions report first.
  const offRevision = effect(() => {
    buffer.revision.get();
    clearTimeout(timer);
    timer = setTimeout(() => side.open && !destroyed && requests.draw(), REDRAW_AFTER);
  });

  drawSelect();
  draw();
  void load();

  return {
    controls: select,
    actions: () => [
      abort
        ? { id: "curl.cancel", label: S.cancel, icon: "stop", run: cancel }
        : { id: "curl.run", label: S.run, icon: "play", title: S.runHint, primary: true, run: () => void run(false) },
      { id: "curl.runAll", label: S.runAll, title: S.runAllHint, disabled: !!abort, run: () => void run(true) },
      {
        id: "curl.panel",
        label: S.panel,
        title: S.panelHint,
        pressed: side.open,
        run() {
          side.open = !side.open;
          draw();
        },
      },
    ],
    destroy() {
      destroyed = true;
      abort?.abort();
      abort = undefined;
      clearTimeout(timer);
      offTopic();
      offRevision();
      panel.destroy();
      requests.destroy();
      if (shared.panels.get(tabId) === controller) shared.panels.delete(tabId);
      select.remove();
      root.remove();
    },
  };
}
