/** Text buffers and their journal rows (explorer.md L141, L197-212, L343-351). */
import type { Eol, JournalEntry, TextEncodingId, Written } from "@kedalion/contract/explorer";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { kindOf, languageFor, type Association } from "../model/kinds";
import { forSave, toEditor, utf8Size } from "../model/save-text";
import { explorerBuffersStrings as S } from "@kedalion/strings";
import type { BufferBanner, BufferMeta, Buffers, Changes, FileRef, NameIndex, Projects, SaveResult, StateDeps, TextBuffer } from "../types";
import { createJournalWriter, type JournalRow } from "./journal";

const AUTO_SAVE_MS = 1000;

const EXTENSIONS: Record<string, string> = {
  text: "txt",
  markdown: "md",
  sql: "sql",
  curl: "curl",
  json: "json",
  yaml: "yaml",
  xml: "xml",
  html: "html",
  css: "css",
  javascript: "js",
  typescript: "ts",
  shell: "sh",
  properties: "properties",
  python: "py",
};

type SaveOptions = NonNullable<Parameters<TextBuffer["save"]>[0]>;

interface Entry {
  buffer: TextBuffer;
  /** The first one owns the journal row. */
  holders: string[];
  /** The text, line ends and encoding as last loaded or saved. */
  saved: string;
  savedEol: Eol;
  savedEncoding: TextEncodingId;
  etag: string;
  hash: string;
  ownEtag?: string;
  saving: boolean;
  /** Raised by every load, so a late reply is dropped. */
  generation: number;
  timer?: ReturnType<typeof setTimeout>;
  /** A recovered row that waits for the file to be read. */
  recovered?: JournalEntry;
  /** A recovered untitled draft is only saved by hand. */
  noAuto?: boolean;
}

const baseName = (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
const fileKey = (ref: FileRef): string => `${ref.project}:${ref.path}`;
const under = (path: string, from: string): boolean => from === "" || path === from || path.startsWith(`${from}/`);
const codeOf = (e: unknown): string => (e instanceof RpcError ? e.code : "unknown");
const failure = (e: unknown) => ({ code: codeOf(e), text: e instanceof Error ? e.message : String(e) });
const BANNERS: Record<string, BufferBanner> = { fileChanged: "stale", exists: "stale", fileReadOnly: "readOnly", fileNotFound: "deleted" };

export function createBuffers(
  deps: StateDeps,
  parts: { changes: Pick<Changes, "on" | "own">; projects: Pick<Projects, "locate" | "list">; names?: Pick<NameIndex, "invalidate"> },
): Buffers {
  const entries = new Set<Entry>();
  const held = new Map<string, Entry>();
  const recovered = signal<JournalEntry[]>([]);
  const savedAs = new Set<(tabId: string, target: string, ref: FileRef | undefined) => void>();

  const autoSaveMode = () => deps.setting<string>("explorer.autoSave");
  const associations = () => deps.setting<Association[] | undefined>("explorer.fileAssociations");
  const forDisk = (text: string, path: string, eol: Eol) =>
    forSave(text, {
      trim: deps.setting<boolean>("explorer.trimTrailingWhitespace"),
      finalNewline: deps.setting<boolean>("explorer.insertFinalNewline"),
      markdown: kindOf(path, associations()) === "markdown",
      eol,
    });
  const absolute = (project: string, path: string) => {
    const root = parts.projects.list.get().find((p) => p.id === project)?.path;
    return root === undefined ? path : `${root.replace(/[\\/]+$/, "")}/${path}`;
  };
  const metaFor = (row: { encoding?: TextEncodingId; eol?: Eol }, text: string, mtime: number): BufferMeta => ({
    encoding: row.encoding ?? "utf8",
    eol: row.eol ?? "LF",
    size: utf8Size(text),
    mtime,
    truncated: false,
    readOnly: false,
  });

  function nameOf(e: Entry): string {
    const ref = e.buffer.ref.get();
    if (ref) return baseName(ref.path);
    const target = e.buffer.untitled.get()?.target;
    return target ? baseName(target) : S.untitled;
  }

  const find = (key: string): Entry | undefined => [...entries].find((e) => e.buffer.key.get() === key);

  function mark(e: Entry): void {
    const b = e.buffer;
    const untitled = b.untitled.get();
    if (untitled) b.dirty.set(!untitled.saved && (b.text.get() !== "" || untitled.target !== undefined));
    else if (!e.recovered) {
      const meta = b.meta.get();
      b.dirty.set(!!meta && (b.text.get() !== e.saved || meta.eol !== e.savedEol || meta.encoding !== e.savedEncoding));
    }
  }

  function rows(): JournalRow[] {
    return [...entries].flatMap((e) => {
      const b = e.buffer;
      // A recovered draft that was not applied yet still has its row on the server.
      if (!b.dirty.get() || e.recovered || e.holders.length === 0) return [];
      const ref = b.ref.get();
      const untitled = b.untitled.get();
      const meta = b.meta.get();
      return [
        {
          id: e,
          tabId: e.holders[0]!,
          name: nameOf(e),
          data: {
            ...(ref
              ? { project: ref.project, path: ref.path, baseEtag: e.etag }
              : { untitled: { lang: untitled!.lang, ...(untitled!.target === undefined ? {} : { target: untitled!.target }) } }),
            ...(meta ? { encoding: meta.encoding, eol: meta.eol } : {}),
            draft: b.text.get(),
          },
        },
      ];
    });
  }

  const journal = createJournalWriter(deps, rows);

  function stopTimer(e: Entry): void {
    if (e.timer !== undefined) clearTimeout(e.timer);
    e.timer = undefined;
  }

  function autoSave(e: Entry): void {
    stopTimer(e);
    const b = e.buffer;
    const untitled = b.untitled.get();
    if (!b.dirty.get() || e.saving || e.recovered || b.status.get() !== "ready" || b.banner.get()) return;
    if (untitled && (untitled.target === undefined || e.noAuto)) return;
    void save(e, {}, true);
  }

  function schedule(e: Entry): void {
    stopTimer(e);
    if (autoSaveMode() === "afterDelay") e.timer = setTimeout(() => autoSave(e), AUTO_SAVE_MS);
  }

  function changed(e: Entry): void {
    mark(e);
    if (!e.buffer.dirty.get()) void journal.drop(e);
    schedule(e);
  }

  function replaceText(e: Entry, text: string): void {
    if (e.buffer.text.get() === text) return;
    e.buffer.text.set(text);
    e.buffer.revision.set(e.buffer.revision.get() + 1);
  }

  /** The file is gone: the recovered draft becomes an untitled one that suggests its place. */
  function detach(e: Entry, row: JournalEntry): void {
    const b = e.buffer;
    e.recovered = undefined;
    e.noAuto = true;
    b.meta.set(metaFor(row, row.draft, row.savedAt));
    b.ref.set(undefined);
    b.untitled.set({ lang: languageFor(baseName(row.path!), undefined, row.draft) ?? "text", target: absolute(row.project!, row.path!), saved: false });
    b.key.set(`untitled:${e.holders[0]}`);
    b.status.set("ready");
    mark(e);
  }

  /** `silent` keeps what is shown until the new content is there, and a draft typed meanwhile wins. */
  async function load(e: Entry, silent = false): Promise<void> {
    const b = e.buffer;
    const ref = b.ref.get();
    if (!ref) return;
    const generation = ++e.generation;
    if (!silent) b.status.set("loading");
    try {
      const read = await deps.call("files.read", { root: ref.project, path: ref.path });
      if (generation !== e.generation) return;
      const row = e.recovered;
      if (silent && !row && b.dirty.get()) return b.banner.set("changed");
      if ("binary" in read) return b.status.set("binary");
      const text = toEditor(read.text);
      e.saved = text;
      e.savedEol = read.eol;
      e.savedEncoding = read.encoding;
      e.etag = read.etag;
      e.hash = read.hash;
      const meta: BufferMeta = {
        encoding: read.encoding,
        eol: read.eol,
        size: read.size,
        mtime: read.mtime,
        truncated: read.truncated,
        readOnly: read.readOnly === true,
      };
      b.error.set(undefined);
      b.banner.set(undefined);
      if (!row) {
        b.meta.set(meta);
        replaceText(e, text);
        mark(e);
      } else {
        e.recovered = undefined;
        b.meta.set({ ...meta, encoding: row.encoding ?? meta.encoding, eol: row.eol ?? meta.eol });
        replaceText(e, row.draft);
        mark(e);
        if (!b.dirty.get()) void journal.drop(e);
        else if (row.baseEtag !== read.etag) {
          // The old etag makes the server refuse a plain save.
          e.etag = row.baseEtag ?? "";
          e.hash = "";
          b.banner.set("stale");
        }
      }
      b.status.set("ready");
    } catch (error) {
      if (generation !== e.generation) return;
      const gone = codeOf(error) === "fileNotFound";
      if (e.recovered && gone) return detach(e, e.recovered);
      if (silent) {
        if (gone) b.banner.set("deleted");
        return;
      }
      b.error.set(failure(error));
      b.status.set("error");
    }
  }

  /** Looks at the disk after a change report. */
  async function check(e: Entry): Promise<void> {
    const b = e.buffer;
    const ref = b.ref.get();
    if (!ref || e.saving || b.status.get() === "loading") return;
    if (b.status.get() === "error") return load(e);
    const generation = e.generation;
    let stat: Written;
    try {
      stat = await deps.call("files.stat", { root: ref.project, path: ref.path });
    } catch (error) {
      if (generation === e.generation && codeOf(error) === "fileNotFound") {
        stopTimer(e);
        b.banner.set("deleted");
      }
      return;
    }
    if (generation !== e.generation || e.saving) return;
    if (b.status.get() === "binary") return load(e, true);
    if (b.banner.get() === "deleted") b.banner.set(undefined);
    if (stat.etag === e.etag || stat.etag === e.ownEtag) return;
    if (b.dirty.get()) b.banner.set("changed");
    else await load(e, true);
  }

  function savedNow(e: Entry, typed: string, written: string, eol: Eol, encoding: TextEncodingId): void {
    const b = e.buffer;
    e.saved = toEditor(written);
    e.savedEol = eol;
    e.savedEncoding = encoding;
    b.banner.set(undefined);
    // Text typed during the save stays as the newer draft.
    if (b.text.get() === typed) replaceText(e, e.saved);
  }

  async function saveFile(e: Entry, ref: FileRef, opts: SaveOptions): Promise<SaveResult> {
    const b = e.buffer;
    if (b.banner.get() === "deleted" && !opts.recreate) return { ok: false, reason: "banner" };
    const typed = b.text.get();
    const { eol, encoding } = b.meta.get()!;
    const text = forDisk(typed, ref.path, eol);
    const where = { root: ref.project, path: ref.path };
    parts.changes.own(ref.project, [ref.path]);
    try {
      let reply: Written;
      if (opts.recreate) {
        reply = await deps.call("files.create", { ...where, kind: "file", text });
        parts.names?.invalidate(ref.project);
        // `create` writes UTF-8 only.
        if (encoding !== "utf8") reply = await deps.call("files.write", { ...where, text, encoding });
      } else {
        reply = await deps.call("files.write", {
          ...where,
          text,
          encoding,
          ...(opts.overwrite ? {} : { expected: { etag: e.etag, hash: e.hash } }),
          ...(opts.unlock ? { unlock: true } : {}),
        });
      }
      parts.changes.own(ref.project, [ref.path]);
      e.generation++;
      e.etag = reply.etag;
      e.ownEtag = reply.etag;
      e.hash = "";
      const meta = b.meta.get()!;
      const readOnly = opts.unlock || opts.recreate ? false : meta.readOnly;
      b.meta.set({ ...meta, size: reply.size, mtime: reply.mtime, readOnly });
      savedNow(e, typed, text, eol, encoding);
      return { ok: true };
    } catch (error) {
      const banner = BANNERS[codeOf(error)];
      if (banner) {
        b.banner.set(banner);
        return { ok: false, reason: "banner" };
      }
      b.error.set(failure(error));
      return { ok: false, reason: "error", text: failure(error).text };
    }
  }

  async function saveUntitled(e: Entry, auto: boolean): Promise<SaveResult> {
    const b = e.buffer;
    const { lang, target: previous } = b.untitled.get()!;
    const typed = b.text.get();
    const { eol, encoding } = b.meta.get()!;
    const pick = () =>
      deps.ask.file({
        mode: "save",
        purpose: "untitled-save",
        name: previous ? baseName(previous) : `untitled.${EXTENSIONS[lang] ?? "txt"}`,
        ...(previous ? { start: previous.slice(0, previous.length - baseName(previous).length) } : {}),
      });
    /** `again`: the target was saved to before, so it is sent as `path`. */
    const write = async (target: string, again: boolean) => {
      const text = forDisk(typed, target, "LF");
      const reply = await deps.call("files.saveNew", { text, encoding, eol, ...(again ? { path: target } : { target }) });
      return { ...reply, text };
    };
    const pickAndWrite = async () => {
      const target = await pick();
      return target === undefined ? undefined : write(target, false);
    };
    try {
      let reply: Awaited<ReturnType<typeof write>> | undefined;
      if (previous === undefined) reply = await pickAndWrite();
      else {
        try {
          reply = await write(previous, true);
        } catch (error) {
          if (codeOf(error) !== "notASaveTarget" || auto) throw error;
          reply = await pickAndWrite();
        }
      }
      if (!reply) return { ok: false, reason: "cancelled" };
      deps.notify.notice(S.savedTo(reply.path));
      // The last holder may have gone while the dialog was open.
      if (!entries.has(e)) return { ok: true };
      const ref = parts.projects.locate(reply.path);
      const tabs = [...e.holders];
      e.noAuto = false;
      e.etag = reply.etag;
      e.ownEtag = reply.etag;
      e.hash = "";
      b.meta.set({ ...b.meta.get()!, size: utf8Size(reply.text), mtime: deps.now() });
      const other = ref && find(fileKey(ref));
      if (other) {
        drop(e);
        for (const tabId of tabs) {
          other.holders.push(tabId);
          held.set(tabId, other);
        }
        void check(other);
      } else {
        void journal.drop(e);
        if (ref) {
          b.ref.set(ref);
          b.untitled.set(undefined);
          b.key.set(fileKey(ref));
        } else b.untitled.set({ lang: b.untitled.get()!.lang, target: reply.path, saved: true });
        savedNow(e, typed, reply.text, eol, encoding);
        mark(e);
      }
      for (const tabId of tabs) for (const fn of [...savedAs]) fn(tabId, reply.path, ref);
      return { ok: true };
    } catch (error) {
      b.error.set(failure(error));
      return { ok: false, reason: "error", text: failure(error).text };
    }
  }

  async function save(e: Entry, opts: SaveOptions, auto = false): Promise<SaveResult> {
    const b = e.buffer;
    if (e.saving) return { ok: false, reason: "busy" };
    if (!b.dirty.get() && !opts.recreate && !opts.overwrite) return { ok: true };
    if (b.status.get() !== "ready" || e.recovered || b.meta.get()!.truncated) return { ok: false, reason: "error" };
    stopTimer(e);
    e.saving = true;
    b.error.set(undefined);
    try {
      const ref = b.ref.get();
      const result = ref ? await saveFile(e, ref, opts) : await saveUntitled(e, auto);
      if (result.ok && entries.has(e)) {
        mark(e);
        if (b.dirty.get()) schedule(e);
        else void journal.drop(e);
      }
      return result;
    } finally {
      e.saving = false;
    }
  }

  async function reload(e: Entry): Promise<boolean> {
    const b = e.buffer;
    if (!b.ref.get()) return true;
    if (b.dirty.get()) {
      const answer = await deps.ask.confirm({ title: S.discardTitle, message: S.discardBody(nameOf(e)), ok: S.discard, danger: true });
      if (!answer.ok) return false;
    }
    stopTimer(e);
    e.recovered = undefined;
    void journal.drop(e);
    await load(e);
    return true;
  }

  function create(init: { key: string; ref?: FileRef; untitled?: { lang: string; target?: string; saved: boolean }; text?: string; meta?: BufferMeta }): Entry {
    const buffer: TextBuffer = {
      key: signal(init.key),
      ref: signal(init.ref),
      untitled: signal(init.untitled),
      status: signal<"loading" | "ready" | "binary" | "error">(init.ref ? "loading" : "ready"),
      error: signal<{ code: string; text: string } | undefined>(undefined),
      meta: signal(init.meta),
      text: signal(init.text ?? ""),
      revision: signal(0),
      dirty: signal(false),
      banner: signal<BufferBanner | undefined>(undefined),
      edit(text) {
        if (buffer.text.get() === text || buffer.meta.get()?.truncated) return;
        unsave();
        buffer.text.set(text);
        changed(e);
      },
      setEncoding: (encoding) => format({ encoding }),
      setEol: (eol) => format({ eol }),
      setLang(lang) {
        const untitled = buffer.untitled.get();
        if (untitled) buffer.untitled.set({ ...untitled, lang });
      },
      reload: () => reload(e),
      save: (opts) => save(e, opts ?? {}),
    };
    const e: Entry = {
      buffer,
      holders: [],
      saved: init.text ?? "",
      savedEol: init.meta?.eol ?? "LF",
      savedEncoding: init.meta?.encoding ?? "utf8",
      etag: "",
      hash: "",
      saving: false,
      generation: 0,
    };
    /** An edit after a save outside the projects makes the tab unsaved again. */
    function unsave(): void {
      const untitled = buffer.untitled.get();
      if (untitled?.saved) buffer.untitled.set({ ...untitled, saved: false });
    }
    function format(patch: Partial<BufferMeta>): void {
      const meta = buffer.meta.get();
      if (!meta || meta.truncated) return;
      unsave();
      buffer.meta.set({ ...meta, ...patch });
      changed(e);
    }
    entries.add(e);
    return e;
  }

  function hold(e: Entry, tabId: string): void {
    const current = held.get(tabId);
    if (current === e) return;
    if (current) release(tabId);
    e.holders.push(tabId);
    held.set(tabId, e);
  }

  function remove(e: Entry): void {
    stopTimer(e);
    e.generation++;
    entries.delete(e);
  }

  function drop(e: Entry): void {
    remove(e);
    void journal.drop(e);
  }

  function release(tabId: string): void {
    const e = held.get(tabId);
    if (!e) return;
    held.delete(tabId);
    e.holders.splice(e.holders.indexOf(tabId), 1);
    if (e.holders.length) journal.moveHolder(e, e.holders[0]!);
    // A draft that was never applied keeps its row.
    else if (e.recovered) remove(e);
    else drop(e);
  }

  function openUntitled(tabId: string, init: Parameters<Buffers["openUntitled"]>[1]): TextBuffer {
    const existing = find(`untitled:${tabId}`);
    if (existing) {
      hold(existing, tabId);
      return existing.buffer;
    }
    const text = toEditor(init.text ?? "");
    const e = create({ key: `untitled:${tabId}`, untitled: { lang: init.lang, target: init.target, saved: init.saved === true }, text, meta: metaFor({}, text, deps.now()) });
    hold(e, tabId);
    mark(e);
    return e.buffer;
  }

  function moved(from: FileRef, to: FileRef): void {
    for (const e of entries) {
      const ref = e.buffer.ref.get();
      if (!ref || ref.project !== from.project || !under(ref.path, from.path)) continue;
      const rest = from.path === "" ? `/${ref.path}` : ref.path.slice(from.path.length);
      const next = { project: to.project, path: `${to.path}${rest}`.replace(/^\//, "") };
      e.buffer.ref.set(next);
      e.buffer.key.set(fileKey(next));
    }
  }

  function restore(row: JournalEntry, tabId: string): TextBuffer {
    recovered.set(recovered.get().filter((r) => r.tabId !== row.tabId));
    if (row.project === undefined || row.path === undefined) {
      release(tabId);
      openUntitled(tabId, { lang: row.untitled?.lang ?? "text", target: row.untitled?.target, text: row.draft });
      const e = held.get(tabId)!;
      e.noAuto = true;
      e.savedEol = row.eol ?? "LF";
      e.savedEncoding = row.encoding ?? "utf8";
      e.buffer.meta.set(metaFor(row, row.draft, row.savedAt));
      journal.adopt(e, row.tabId);
      return e.buffer;
    }
    const ref = { project: row.project, path: row.path };
    let e = find(fileKey(ref));
    if (e) {
      hold(e, tabId);
      // A draft typed in the open tab is newer than the recovered one.
      if (e.buffer.dirty.get()) return e.buffer;
    } else {
      e = create({ key: fileKey(ref), ref, text: row.draft, meta: metaFor(row, row.draft, row.savedAt) });
      hold(e, tabId);
    }
    e.recovered = row;
    e.buffer.dirty.set(true);
    journal.adopt(e, row.tabId);
    void load(e);
    return e.buffer;
  }

  const off = parts.changes.on((event) => {
    for (const c of event.changes) {
      if (c.kind === "renamed" && c.from !== undefined) moved({ project: event.project, path: c.from }, { project: event.project, path: c.to ?? c.path });
    }
    for (const e of [...entries]) {
      const ref = e.buffer.ref.get();
      if (!ref || ref.project !== event.project) continue;
      if (event.reload || event.changes.some((c) => under(ref.path, c.path))) void check(e);
    }
  });

  return {
    open(ref, holder) {
      let e = find(fileKey(ref));
      if (e) hold(e, holder);
      else {
        e = create({ key: fileKey(ref), ref: { ...ref } });
        hold(e, holder);
        void load(e);
      }
      return e.buffer;
    },
    openUntitled,
    of: (tabId) => held.get(tabId)?.buffer,
    holders: (b) => [...([...entries].find((e) => e.buffer === b)?.holders ?? [])],
    release,
    moved,
    blurred(tabId) {
      if (autoSaveMode() !== "onFocusChange") return;
      if (tabId === undefined) for (const e of [...entries]) autoSave(e);
      else {
        const e = held.get(tabId);
        if (e) autoSave(e);
      }
    },
    counts() {
      const dirty = [...entries].filter((e) => e.buffer.dirty.get());
      const unsaved = dirty.filter((e) => e.buffer.ref.get()).length;
      return { unsaved, untitled: dirty.length - unsaved };
    },
    recovered,
    async loadJournal() {
      try {
        const reply = await deps.call("explorer.journal.list", {});
        recovered.set(reply.entries);
      } catch {
        deps.notify.errorBar("explorer", S.journalLoadFailed);
      }
    },
    restore,
    async discardRecovered(tabId) {
      const row = recovered.get().find((r) => r.tabId === tabId);
      recovered.set(recovered.get().filter((r) => r.tabId !== tabId));
      // An open draft of the same file has taken the row over.
      const open = row?.project !== undefined && row.path !== undefined ? find(fileKey({ project: row.project, path: row.path })) : undefined;
      if (open && journal.has(open)) return;
      try {
        await deps.call("explorer.journal.delete", { tabId });
      } catch {
        deps.notify.errorBar("explorer", S.journalDeleteFailed);
      }
    },
    flush: (opts) => journal.flush(opts),
    onSavedAs(fn) {
      savedAs.add(fn);
      return () => {
        savedAs.delete(fn);
      };
    },
    dispose() {
      off();
      journal.dispose();
      for (const e of [...entries]) remove(e);
      held.clear();
      savedAs.clear();
    },
  };
}
