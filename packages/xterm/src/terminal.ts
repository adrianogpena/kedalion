import { ClipboardAddon } from "@xterm/addon-clipboard";
import { FitAddon } from "@xterm/addon-fit";
import { LigaturesAddon } from "@xterm/addon-ligatures";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type IDecoration, type IDisposable, type IMarker } from "@xterm/xterm";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { MAX_COLS, MAX_ROWS } from "@kedalion/contract/terminal-protocol";
import { ask as askService, notify, type ConfirmOptions, type ConfirmResult } from "../../ui/src/core/services";
import { createConnection, type Connection, type ConnectionStatus, type SocketLike } from "./connection";
import { MAX_MATCHES, searchLines, stepIndex, type FindMatch, type FindOptions } from "./find";
import { PANE_COMMANDS, SHIFT_ENTER_SEQUENCE, buildKeyTable, terminalKeyAction, type KeyTable, type PaneCommand } from "./keys";
import { createRunState, isOpenableLink, parseOsc133 } from "./osc";
import { findPathLinks } from "./paths";
import { createPasteHistory, pasteNeedsWarning, pasteSummary, placeholderAt, sanitizePaste, trimCopied } from "./paste";
import { xtermTerminalStrings as S } from "@kedalion/strings";
import { fill } from "./fill";
import { createColorReader, findColors, readFontMono, xtermTheme } from "./theme";

export type TerminalSettings = {
  fontSize?: number;
  cursorStyle?: "block" | "bar" | "underline";
  cursorBlink?: boolean;
  copyOnSelect?: boolean;
  rightClickPaste?: boolean;
  ligatures?: boolean;
  scrollbar?: "visible" | "hover" | "hidden";
  scrollback?: number;
  [key: string]: unknown;
};

export type CreateTerminalOptions = {
  open(): Promise<{ session: string; ticket: string }>;
  view: "interactive" | "preview";
  settings: TerminalSettings;
  onTitle?(title: string): void;
  onExit?(code: number | null): void;
  onLink?(uri: string): void;
  onStatus?(status: ConnectionStatus): void;
  onCommand?(running: boolean, code?: number | null): void;
  onBell?(): void;
  /** File paths in the output become links: `resolve` gives the existing absolute path of each (null: none). */
  links?: {
    resolve(paths: string[]): Promise<(string | null)[]>;
    open(path: string, line?: number): void;
  };
  /** True: the app takes this key, the program does not get it. */
  appKey?(e: KeyboardEvent): boolean;
  /** The find chord was pressed: the host shows its find bar. */
  onFind?(): void;
  /** Shell id of the session, for the paste continuation (`bash`, `pwsh`, ...). */
  shell?: string;
  /** Rebound pane command chords and the app chords that pass through. */
  keys?: Parameters<typeof buildKeyTable>[0];
  appChords?: readonly string[];
  confirm?(opts: ConfirmOptions): Promise<ConfirmResult>;
  createSocket?(url: string): SocketLike;
  baseUrl?: string;
  /** False: the terminal does not take keyboard focus when it connects (default true). */
  autoFocus?: boolean;
};

export type FindHit = { index: number; count: number };

export type TerminalHandle = {
  focus(): void;
  find(query: string, opts?: FindOptions & { backwards?: boolean }): boolean;
  onFindResults(cb: (hit: FindHit) => void): void;
  clearFind(): void;
  paste(text: string): void;
  /** Sends `text` and Enter straight to the process, as typed. */
  submit(text: string): void;
  setSettings(s: TerminalSettings): void;
  runCommand(id: PaneCommand): void;
  scrollToPrompt(dir: 1 | -1): boolean;
  status(): ConnectionStatus;
  retry(): void;
  /** Whether the pane is on screen, for the server's `visible`. */
  setVisible(visible: boolean): void;
  destroy(): void;
};

const MIN_ZOOM = 6;
const MAX_ZOOM = 72;
/** Half the padding on top and none at the bottom, as in 1.x: the screen edge already leaves room there. */
const PADDING = "4px 8px 0 8px";
const MAX_DECORATIONS = 500;

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export function createTerminal(el: HTMLElement, o: CreateTerminalOptions): TerminalHandle {
  const preview = o.view === "preview";
  let settings = o.settings;
  let zoom: number | undefined;
  const table: KeyTable = buildKeyTable(o.keys, o.appChords);
  const confirm = o.confirm ?? ((c: ConfirmOptions) => askService.confirm(c));
  const readColor = createColorReader();

  el.classList.add("kd-term");
  el.classList.toggle("preview", preview);

  const term = new Terminal({
    allowProposedApi: true,
    fontFamily: readFontMono(),
    fontSize: settings.fontSize ?? 13,
    lineHeight: 1,
    letterSpacing: 0,
    fontWeight: "normal",
    fontWeightBold: "bold",
    minimumContrastRatio: 1,
    scrollSensitivity: 1,
    fastScrollSensitivity: 5,
    macOptionIsMeta: false,
    disableStdin: preview,
    cursorBlink: !preview && !!settings.cursorBlink,
    cursorStyle: settings.cursorStyle ?? "underline",
    scrollback: settings.scrollback ?? 5000,
    theme: xtermTheme(readColor),
    linkHandler: { activate: (_e, uri) => openLink(uri), allowNonHttpProtocols: false },
  });

  function openLink(uri: string): void {
    if (!isOpenableLink(uri)) return;
    if (o.onLink) o.onLink(uri);
    else window.open(uri, "_blank", "noopener");
  }

  const fitAddon = new FitAddon();
  const searchAddon = new SearchAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(searchAddon);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.loadAddon(new WebLinksAddon((_e, uri) => openLink(uri)));
  if (!preview) {
    term.loadAddon(
      new ClipboardAddon(undefined, {
        readText: () => "",
        writeText: async (_selection: string, text: string) => {
          await navigator.clipboard?.writeText(text).catch(() => {});
        },
      }),
    );
  }
  term.open(el);
  const xtermEl = term.element;
  if (xtermEl && !preview) xtermEl.style.padding = PADDING;

  const subs: IDisposable[] = [];
  const cleanups: (() => void)[] = [];

  const applyTheme = () => {
    term.options.theme = xtermTheme(readColor);
    const bg = readColor("--sunk");
    if (bg) el.style.background = bg;
  };
  applyTheme();
  const themeObserver = new MutationObserver(applyTheme);
  themeObserver.observe(document.documentElement, { attributes: true });
  const scheme = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
  scheme?.addEventListener?.("change", applyTheme);

  // WebGL: a failure or lost context drops it for good; ligatures only with WebGL.
  let webgl: WebglAddon | null = null;
  let webglFailed = false;
  let ligatures: LigaturesAddon | null = null;
  const dropWebgl = () => {
    ligatures?.dispose();
    ligatures = null;
    webgl?.dispose();
    webgl = null;
  };
  const syncRenderer = () => {
    if (!webgl && !webglFailed) {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          webglFailed = true;
          dropWebgl();
        });
        term.loadAddon(addon);
        webgl = addon;
      } catch {
        webglFailed = true;
        webgl = null;
      }
    }
    const wantLigatures = !!settings.ligatures && webgl !== null;
    if (!wantLigatures) {
      ligatures?.dispose();
      ligatures = null;
    } else if (!ligatures) {
      ligatures = new LigaturesAddon();
      term.loadAddon(ligatures);
    }
  };

  const fit = () => {
    if (preview || !el.isConnected || el.clientWidth === 0 || el.clientHeight === 0) return;
    try {
      fitAddon.fit();
    } catch {
      // not rendered yet
    }
  };

  let sessionCols = 0;
  const scalePreview = () => {
    if (!preview || !xtermEl || !sessionCols) return;
    xtermEl.style.transform = "";
    const w = xtermEl.offsetWidth;
    const h = xtermEl.offsetHeight;
    if (!w || !h || !el.clientWidth || !el.clientHeight) return;
    const s = Math.min(1, el.clientWidth / w, el.clientHeight / h);
    xtermEl.style.transform = `scale(${s})`;
  };

  const resizeObserver = new ResizeObserver(() => (preview ? scalePreview() : fit()));
  resizeObserver.observe(el);

  const applySettings = () => {
    term.options.fontSize = zoom ?? settings.fontSize ?? 13;
    term.options.cursorStyle = settings.cursorStyle ?? "underline";
    term.options.cursorBlink = !preview && !!settings.cursorBlink;
    term.options.scrollback = settings.scrollback ?? 5000;
    term.options.fontFamily = readFontMono();
    el.classList.toggle("scrollbar-hover", settings.scrollbar === "hover");
    el.classList.toggle("scrollbar-hidden", settings.scrollbar === "hidden");
    syncRenderer();
    fit();
    scalePreview();
  };

  // Shell integration: prompt markers and running state.
  const prompts: IMarker[] = [];
  const runState = createRunState((running, code) => o.onCommand?.(running, code));
  subs.push(
    term.parser.registerOscHandler(133, (data) => {
      const mark = parseOsc133(data);
      if (!mark) return true;
      runState.feed(mark);
      if (mark.kind === "A") {
        for (let i = prompts.length - 1; i >= 0; i--) if (prompts[i]!.isDisposed) prompts.splice(i, 1);
        const marker = term.registerMarker(0);
        if (marker) prompts.push(marker);
      }
      return true;
    }),
    term.onBell(() => o.onBell?.()),
  );

  const scrollToPrompt = (dir: 1 | -1): boolean => {
    const lines = prompts.filter((p) => !p.isDisposed).map((p) => p.line);
    const top = term.buffer.active.viewportY;
    const target = dir < 0 ? [...lines].reverse().find((l) => l < top) : lines.find((l) => l > top);
    if (target === undefined) {
      if (dir > 0) term.scrollToBottom();
      return false;
    }
    term.scrollToLine(target);
    return true;
  };

  // Connection.
  const encoder = new TextEncoder();
  let conn: Connection;
  let shown = true;
  const sendVisible = () => {
    if (preview) return;
    conn.sendControl({ type: "visible", visible: shown && document.visibilityState !== "hidden" && document.hasFocus() });
  };
  const sendSize = () => {
    if (preview) return;
    conn.sendControl({ type: "resize", cols: clamp(term.cols, 1, MAX_COLS), rows: clamp(term.rows, 1, MAX_ROWS) });
  };

  const resetPrompts = () => {
    for (const p of prompts.splice(0)) p.dispose();
    runState.reset();
  };

  conn = createConnection(
    {
      open: o.open,
      createSocket: o.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      baseUrl: o.baseUrl,
    },
    {
      onOutput: (data) => term.write(data),
      onHello: (hello) => {
        resetPrompts();
        term.reset();
        if (preview) {
          sessionCols = hello.cols;
          term.resize(hello.cols, hello.rows);
          scalePreview();
          return;
        }
        fit();
        if (term.cols !== hello.cols || term.rows !== hello.rows) sendSize();
        if (o.autoFocus !== false) term.focus();
        sendVisible();
      },
      onExit: (code) => o.onExit?.(code),
      onTitle: (title) => o.onTitle?.(title),
      onStatus: (s) => o.onStatus?.(s),
    },
  );

  if (!preview) {
    subs.push(
      term.onData((d) => void conn.sendInput(encoder.encode(d))),
      term.onBinary((d) => {
        const bytes = new Uint8Array(d.length);
        for (let i = 0; i < d.length; i++) bytes[i] = d.charCodeAt(i) & 0xff;
        conn.sendInput(bytes);
      }),
      term.onResize(() => sendSize()),
    );
    const onVisibility = () => sendVisible();
    window.addEventListener("focus", onVisibility);
    window.addEventListener("blur", onVisibility);
    document.addEventListener("visibilitychange", onVisibility);
    cleanups.push(() => {
      window.removeEventListener("focus", onVisibility);
      window.removeEventListener("blur", onVisibility);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  }

  // Clipboard and paste.
  const pasteHistory = createPasteHistory();
  const writeClipboard = (text: string) => navigator.clipboard?.writeText(text).catch(() => {});
  const copySelection = () => {
    const text = trimCopied(term.getSelection());
    if (!text) return;
    void writeClipboard(text);
    notify.notice(S.copied);
  };

  const paste = async (text: string): Promise<void> => {
    if (preview || !text) return;
    if (!pasteNeedsWarning(text)) {
      term.paste(text);
      return;
    }
    const sum = pasteSummary(text);
    pasteHistory.add(text);
    const res = await confirm({
      title: sum.lines > 1 ? fill(S.pasteTitleLines, { n: sum.lines }) : fill(S.pasteTitleLarge, { chars: sum.chars }),
      message: S.pasteReview,
      input: { value: text, multiline: true },
      ok: S.pasteSanitize,
      alt: S.pastePlain,
    });
    // `alt` carries no value: the dialog gives the edited text with OK only.
    const edited = res.value ?? text;
    if (res.choice === "alt") term.paste(edited);
    else if (res.ok) {
      const clean = sanitizePaste(edited, { bracketed: term.modes.bracketedPasteMode, shell: o.shell });
      if (clean) term.paste(clean);
    }
  };
  const pasteFromClipboard = () => {
    void navigator.clipboard?.readText().then((t) => paste(t), () => {});
  };

  const pasteEdit = async (): Promise<void> => {
    const b = term.buffer.active;
    const row = term.hasSelection() ? term.getSelection() : (b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? "");
    const ph = placeholderAt(row, term.hasSelection() ? 0 : b.cursorX);
    const n = ph && pasteHistory.get(ph.n) !== undefined ? ph.n : pasteHistory.last();
    const original = n === undefined ? undefined : pasteHistory.get(n);
    if (n === undefined || original === undefined) {
      notify.notice(S.pasteEditNone);
      return;
    }
    const res = await confirm({
      title: fill(S.pasteReviewTitle, { n }),
      message: S.pasteReviewHint,
      input: { value: original, multiline: true },
      ok: S.pasteUpdate,
    });
    if (!res.ok || res.value === undefined) return;
    pasteHistory.set(n, res.value);
    const clean = sanitizePaste(res.value, { bracketed: term.modes.bracketedPasteMode, shell: o.shell });
    if (clean) term.paste(clean);
  };

  const runCommand = (id: PaneCommand) => {
    const base = zoom ?? settings.fontSize ?? 13;
    switch (id) {
      case "terminal.zoomIn":
        zoom = clamp(base + 1, MIN_ZOOM, MAX_ZOOM);
        applySettings();
        break;
      case "terminal.zoomOut":
        zoom = clamp(base - 1, MIN_ZOOM, MAX_ZOOM);
        applySettings();
        break;
      case "terminal.zoomReset":
        zoom = undefined;
        applySettings();
        break;
      case "terminal.scrollLineUp":
        term.scrollLines(-1);
        break;
      case "terminal.scrollLineDown":
        term.scrollLines(1);
        break;
      case "terminal.scrollPageUp":
        term.scrollPages(-1);
        break;
      case "terminal.scrollPageDown":
        term.scrollPages(1);
        break;
      case "terminal.scrollTop":
        term.scrollToTop();
        break;
      case "terminal.scrollBottom":
        term.scrollToBottom();
        break;
      case "terminal.clear":
        term.clear();
        conn.sendControl({ type: "clear" });
        break;
      case "terminal.pasteEdit":
        void pasteEdit();
        break;
    }
  };

  if (!preview) {
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const action = terminalKeyAction(e, term.hasSelection(), table);
      switch (action) {
        case "terminal":
          return !o.appKey?.(e);
        case "app":
          return false;
        case "find":
          e.preventDefault();
          o.onFind?.();
          return false;
        case "prevCommand":
          e.preventDefault();
          scrollToPrompt(-1);
          return false;
        case "nextCommand":
          e.preventDefault();
          scrollToPrompt(1);
          return false;
        case "copy":
          e.preventDefault();
          copySelection();
          return false;
        case "paste":
          e.preventDefault();
          pasteFromClipboard();
          return false;
        case "shiftEnter":
          e.preventDefault();
          conn.sendInput(encoder.encode(SHIFT_ENTER_SEQUENCE));
          return false;
        default:
          if (action in PANE_COMMANDS) {
            e.preventDefault();
            runCommand(action);
            return false;
          }
          return true;
      }
    });

    subs.push(
      term.onSelectionChange(() => {
        if (settings.copyOnSelect && term.hasSelection()) {
          void writeClipboard(trimCopied(term.getSelection()));
          notify.notice(S.copied);
        }
      }),
    );
    const onContextMenu = (e: MouseEvent) => {
      if (!settings.rightClickPaste) return;
      e.preventDefault();
      pasteFromClipboard();
    };
    const onPasteEvent = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text/plain");
      e.preventDefault();
      e.stopImmediatePropagation();
      if (text) void paste(text);
    };
    el.addEventListener("contextmenu", onContextMenu);
    el.addEventListener("paste", onPasteEvent, true);
    cleanups.push(() => {
      el.removeEventListener("contextmenu", onContextMenu);
      el.removeEventListener("paste", onPasteEvent, true);
    });
  }

  // Find: the search addon for plain text, re2js over the buffer for regex.
  let findCb: ((hit: FindHit) => void) | undefined;
  let regexState: { query: string; caseSensitive: boolean; matches: FindMatch[]; index: number } | undefined;
  let regexDecos: IDecoration[] = [];
  subs.push(
    searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (!regexState) findCb?.({ index: resultIndex, count: resultCount });
    }),
  );
  const clearRegex = () => {
    for (const d of regexDecos) d.dispose();
    regexDecos = [];
    regexState = undefined;
  };
  const bufferLines = (): string[] => {
    const buf = term.buffer.active;
    const out: string[] = [];
    for (let y = 0; y < buf.length; y++) out.push(buf.getLine(y)?.translateToString(true) ?? "");
    return out;
  };
  const decorateMatches = (state: NonNullable<typeof regexState>) => {
    for (const d of regexDecos) d.dispose();
    regexDecos = [];
    const colors = findColors(readColor);
    const buf = term.buffer.active;
    const cursorAbs = buf.baseY + buf.cursorY;
    const near = state.matches
      .map((m, i) => ({ m, i }))
      .sort((a, b) => Math.abs(a.i - state.index) - Math.abs(b.i - state.index))
      .slice(0, MAX_DECORATIONS);
    for (const { m, i } of near) {
      const marker = term.registerMarker(m.row - cursorAbs);
      if (!marker) continue;
      const deco = term.registerDecoration({
        marker,
        x: m.col,
        width: m.len,
        backgroundColor: i === state.index ? colors.activeMatchBackground : colors.matchBackground,
      });
      if (deco) regexDecos.push(deco);
    }
  };
  const findRegex = (query: string, f: FindOptions & { backwards?: boolean }): boolean => {
    const caseSensitive = !!f.caseSensitive;
    if (!regexState || regexState.query !== query || regexState.caseSensitive !== caseSensitive) {
      searchAddon.clearDecorations();
      clearRegex();
      regexState = { query, caseSensitive, matches: searchLines(bufferLines(), query, { regex: true, caseSensitive }), index: -1 };
    }
    const state = regexState;
    state.index = stepIndex(state.index, state.matches.length, f.backwards ? -1 : 1);
    const m = state.matches[state.index];
    findCb?.({ index: state.index, count: Math.min(state.matches.length, MAX_MATCHES) });
    if (!m) {
      term.clearSelection();
      decorateMatches(state);
      return false;
    }
    term.select(m.col, m.row, m.len);
    term.scrollToLine(Math.max(0, m.row - Math.floor(term.rows / 2)));
    decorateMatches(state);
    return true;
  };
  const findPlain = (query: string, f: FindOptions & { backwards?: boolean }): boolean => {
    if (regexState) clearRegex();
    const opts = { caseSensitive: !!f.caseSensitive, regex: false, decorations: findColors(readColor) };
    return f.backwards ? searchAddon.findPrevious(query, opts) : searchAddon.findNext(query, opts);
  };

  const links = o.links;
  if (links && !preview) {
    subs.push(
      term.registerLinkProvider({
        provideLinks(y, cb) {
          const found = findPathLinks(term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "");
          if (!found.length) return cb(undefined);
          links.resolve(found.map((l) => l.text).slice(0, 100)).then(
            (paths) =>
              cb(
                found.flatMap((l, i) => {
                  const path = paths[i];
                  if (!path) return [];
                  return [{ range: { start: { x: l.start + 1, y }, end: { x: l.end, y } }, text: l.text, activate: () => links.open(path, l.line) }];
                }),
              ),
            () => cb(undefined),
          );
        },
      }),
    );
  }

  applySettings();
  conn.start();

  return {
    focus: () => term.focus(),
    find: (query, f = {}) => {
      if (!query) return false;
      return f.regex ? findRegex(query, f) : findPlain(query, f);
    },
    onFindResults: (cb) => {
      findCb = cb;
    },
    clearFind: () => {
      searchAddon.clearDecorations();
      clearRegex();
      term.clearSelection();
    },
    paste: (text) => void paste(text),
    submit: (text) => void conn.sendInput(encoder.encode(`${text}\r`)),
    setSettings: (s) => {
      settings = s;
      applySettings();
    },
    runCommand,
    scrollToPrompt,
    status: () => conn.status(),
    retry: () => conn.retry(),
    setVisible: (visible) => {
      shown = visible;
      sendVisible();
    },
    destroy: () => {
      conn.destroy();
      resizeObserver.disconnect();
      themeObserver.disconnect();
      scheme?.removeEventListener?.("change", applyTheme);
      for (const c of cleanups) c();
      clearRegex();
      resetPrompts();
      for (const s of subs) s.dispose();
      dropWebgl();
      term.dispose();
      el.classList.remove("kd-term", "preview", "scrollbar-hover", "scrollbar-hidden");
    },
  };
}
