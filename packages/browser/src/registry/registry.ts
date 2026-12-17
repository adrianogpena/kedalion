// Tab registry rules: pure, synchronous, in memory, no CDP. Spec: browser.md L26-31, L64-66, L427-430.
import { AppError } from "@kedalion/contract";
import type { Caller, OpenedBy, ResolveKind, TabRecord } from "../types";

export interface RegistryOptions {
  maxTabs(): number;
  now(): number;
  isLaunchLive(launchId: string): boolean;
  titleOf(launchId: string): string | undefined;
  /** Id of the n-th tab; default `t<n>`. Must not repeat while a tab with that id exists. */
  newId?(n: number): string;
}
export type OpenPlan = { action: "new" } | { action: "reuse"; id: string };

export interface TabRegistry {
  /** Assigns the next `t<n>` id. */
  add(rec: Omit<TabRecord, "id" | "openedAt" | "lastUsedAt">): TabRecord;
  update(id: string, patch: Partial<Omit<TabRecord, "id">>): TabRecord | undefined;
  remove(id: string): void;
  list(): TabRecord[];
  get(id: string): TabRecord | undefined;
  byTarget(targetId: string): TabRecord | undefined;
  /** Throws unknown_tab / no_tab / invalid_args per spec; touches lastUsedAt. */
  resolve(caller: Caller, tab: string | undefined, kind: ResolveKind, active: string | undefined): TabRecord;
  /** Throws tabs_pinned. */
  planOpen(caller: Caller, opts: { newTab?: boolean; openedBy?: OpenedBy }): OpenPlan;
  /** Throws not_owner / invalid_args (pinned). */
  assertCanClose(caller: Caller, rec: TabRecord, force: boolean): void;
  setPin(caller: Caller, id: string, on: boolean, force: boolean): TabRecord;
  /** Ends the launch's pins; its tabs stay (owner shown `ended: <title>`). */
  launchEnded(launchId: string): void;
  /** Ids with their reason: blank, duplicate of <id>, ended session. */
  stale(active: string | undefined): { id: string; reason: string }[];
  /** `<title>` for a launch owner, `user`, `anonymous`, `ended: <title>`. */
  ownerLabel(rec: TabRecord): string;
  /** The owner label as text plus the `ended` flag; undefined for `user` tabs. */
  ownerInfo(rec: TabRecord): { text: string; ended: boolean } | undefined;
  reset(): void;
}

type Code = "no_tab" | "unknown_tab" | "not_owner" | "tabs_pinned" | "invalid_args";
const KIND: Record<Code, "notfound" | "forbidden" | "invalid"> = {
  no_tab: "notfound",
  unknown_tab: "notfound",
  not_owner: "forbidden",
  tabs_pinned: "invalid",
  invalid_args: "invalid",
};
function fail(code: Code, message: string): AppError {
  return new AppError(KIND[code], code, message);
}

const USER = "user";
const ANON = "anonymous";

function isBlank(rec: TabRecord): boolean {
  return !rec.loading && (rec.url === "" || rec.url === "about:blank");
}

export function createRegistry(opts: RegistryOptions): TabRegistry {
  const tabs = new Map<string, TabRecord>();
  let counter = 0;

  const keyOf = (caller: Caller): string => (caller === null || caller === "" ? ANON : caller);
  const isSession = (owner: string): boolean => owner !== USER && owner !== ANON;
  const ended = (rec: TabRecord): boolean => isSession(rec.owner) && !opts.isLaunchLive(rec.owner);
  const liveOwned = (rec: TabRecord): boolean => isSession(rec.owner) && opts.isLaunchLive(rec.owner);

  function label(rec: TabRecord): string {
    if (rec.owner === USER) return "user";
    if (rec.owner === ANON) return "anonymous";
    const title = opts.titleOf(rec.owner) ?? rec.owner;
    return opts.isLaunchLive(rec.owner) ? title : `ended: ${title}`;
  }

  function require(id: string): TabRecord {
    const rec = tabs.get(id);
    if (!rec) throw fail("unknown_tab", `Unknown tab: ${id}. Use browser_tabs to list the tabs.`);
    return rec;
  }

  function touch(rec: TabRecord): TabRecord {
    rec.lastUsedAt = opts.now();
    return rec;
  }

  function newest(list: TabRecord[]): TabRecord | undefined {
    let best: TabRecord | undefined;
    for (const r of list) if (!best || r.lastUsedAt > best.lastUsedAt) best = r;
    return best;
  }

  function oldest(list: TabRecord[]): TabRecord | undefined {
    let best: TabRecord | undefined;
    for (const r of list) if (!best || r.openedAt < best.openedAt) best = r;
    return best;
  }

  return {
    add(rec) {
      counter += 1;
      const now = opts.now();
      let id = opts.newId ? opts.newId(counter) : `t${counter}`;
      while (tabs.has(id)) id = opts.newId ? opts.newId(counter) : `t${(counter += 1)}`;
      const full: TabRecord = { ...rec, id, openedAt: now, lastUsedAt: now };
      tabs.set(full.id, full);
      return full;
    },
    update(id, patch) {
      const rec = tabs.get(id);
      if (!rec) return undefined;
      const { id: _ignored, ...rest } = patch as Partial<TabRecord>;
      Object.assign(rec, rest);
      return rec;
    },
    remove(id) {
      tabs.delete(id);
    },
    list: () => [...tabs.values()],
    get: (id) => tabs.get(id),
    byTarget(targetId) {
      for (const rec of tabs.values()) if (rec.targetId === targetId) return rec;
      return undefined;
    },
    resolve(caller, tab, kind, active) {
      const key = keyOf(caller);
      if (tab !== undefined && tab !== "") return touch(require(tab));
      if (key === ANON) {
        if (kind === "act") throw fail("invalid_args", "pass tab=<id> (calls without a session id must name the tab)");
        const rec = active !== undefined ? tabs.get(active) : undefined;
        if (!rec) throw fail("no_tab", "you have no tab; use browser_open");
        return touch(rec);
      }
      if (key === USER) {
        const rec = (active !== undefined ? tabs.get(active) : undefined) ?? newest([...tabs.values()].filter((r) => r.owner === USER));
        if (!rec) throw fail("no_tab", "you have no tab; use browser_open");
        return touch(rec);
      }
      const rec = newest([...tabs.values()].filter((r) => r.owner === key));
      if (!rec) throw fail("no_tab", "you have no tab; use browser_open");
      return touch(rec);
    },
    planOpen(caller, o) {
      const key = keyOf(caller);
      if (key === USER || (o.openedBy !== undefined && o.openedBy !== "mcp")) return { action: "new" };
      const all = [...tabs.values()];
      const own = all.filter((r) => r.owner === key);
      const ownFree = own.filter((r) => r.pinned === null);
      const max = opts.maxTabs();
      if (!o.newTab && ownFree.length > 0) return { action: "reuse", id: newest(ownFree)!.id };
      if (all.length < max) return { action: "new" };
      if (own.length === 0) {
        const blank = oldest(all.filter((r) => r.pinned === null && r.owner !== USER && !liveOwned(r) && isBlank(r)));
        if (blank) return { action: "reuse", id: blank.id };
        const dead = oldest(all.filter((r) => r.pinned === null && ended(r)));
        if (dead) return { action: "reuse", id: dead.id };
        return { action: "new" };
      }
      const victim = oldest(ownFree);
      if (victim) return { action: "reuse", id: victim.id };
      throw fail("tabs_pinned", `All ${own.length} tabs are pinned (limit ${max}). Unpin or close one with browser_tabs, then try again.`);
    },
    assertCanClose(caller, rec, force) {
      const key = keyOf(caller);
      if (key === USER || force) return;
      if (rec.owner !== key) {
        throw fail("not_owner", `tab ${rec.id} belongs to ${label(rec)}; pass force=true only when the user asked`);
      }
      if (rec.pinned !== null) {
        throw fail("invalid_args", `tab ${rec.id} is pinned; unpin it with browser_tabs first or pass force=true`);
      }
    },
    setPin(caller, id, on, force) {
      const key = keyOf(caller);
      const rec = require(id);
      if (key !== USER && !force && rec.owner !== key) {
        throw fail("not_owner", `tab ${rec.id} belongs to ${label(rec)}; pass force=true only when the user asked`);
      }
      rec.pinned = on ? key : null;
      return rec;
    },
    launchEnded(launchId) {
      for (const rec of tabs.values()) if (rec.pinned === launchId) rec.pinned = null;
    },
    stale(active) {
      const out: { id: string; reason: string }[] = [];
      const seen = new Map<string, string>();
      const all = [...tabs.values()];
      const activeRec = active !== undefined ? tabs.get(active) : undefined;
      const ordered = activeRec ? [activeRec, ...all.filter((r) => r !== activeRec)] : all;
      const reasons = new Map<string, string>();
      for (const rec of ordered) {
        if (rec.pinned !== null || rec.id === active) {
          if (!isBlank(rec) && rec.url !== "" && !seen.has(rec.url)) seen.set(rec.url, rec.id);
          continue;
        }
        if (ended(rec)) reasons.set(rec.id, "ended session");
        else if (isBlank(rec)) reasons.set(rec.id, "blank");
        else if (rec.url !== "" && seen.has(rec.url)) reasons.set(rec.id, `duplicate of ${seen.get(rec.url)}`);
        else if (rec.url !== "") seen.set(rec.url, rec.id);
      }
      for (const rec of all) {
        const reason = reasons.get(rec.id);
        if (reason) out.push({ id: rec.id, reason });
      }
      return out;
    },
    ownerLabel: label,
    ownerInfo(rec) {
      if (rec.owner === USER) return undefined;
      const isEnded = ended(rec);
      const text = label(rec);
      return { text: isEnded ? text.replace(/^ended: /, "") : text, ended: isEnded };
    },
    reset() {
      tabs.clear();
      counter = 0;
    },
  };
}
