import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BodySpill, type CdpSession, createConsoleLog, createNetworkLog } from "@kedalion/cdp";
import type { TabEvents } from "../types";

export const TAB_BUDGET_BYTES = 32 * 1024 * 1024;

export interface EventStore {
  attach(tabId: string, session: CdpSession, opts?: { cap?: number }): TabEvents;
  get(tabId: string): TabEvents | undefined;
  drop(tabId: string): void;
  clear(): void;
}

interface Tab {
  events: TabEvents;
  keys: Set<string>;
  dispose(): void;
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");

/** Wipes and recreates `dir` (0700, files 0600); spills least-recently-read bodies above `budgetBytes` (default 32 MB per tab). */
export function createEventStore(opts: { dir: string; budgetBytes?: number }): EventStore {
  const budget = opts.budgetBytes ?? TAB_BUDGET_BYTES;
  rmSync(opts.dir, { recursive: true, force: true });
  mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(opts.dir, 0o700);
  } catch {
    // not supported on this platform
  }
  const tabs = new Map<string, Tab>();

  const spillFor = (tabId: string, keys: Set<string>): BodySpill => {
    const file = (key: string) => join(opts.dir, `${safe(tabId)}-${safe(key)}.json`);
    return {
      put(key, text) {
        writeFileSync(file(key), text, { mode: 0o600 });
        keys.add(key);
      },
      get(key) {
        try {
          return readFileSync(file(key), "utf8");
        } catch {
          return undefined;
        }
      },
      drop(key) {
        keys.delete(key);
        rmSync(file(key), { force: true });
      },
    };
  };

  const release = (tabId: string, tab: Tab) => {
    tab.dispose();
    const spill = spillFor(tabId, tab.keys);
    for (const key of [...tab.keys]) spill.drop(key);
    tabs.delete(tabId);
  };

  return {
    attach(tabId, session, o = {}) {
      const existing = tabs.get(tabId);
      if (existing) release(tabId, existing);
      const keys = new Set<string>();
      const capOpt = o.cap !== undefined ? { cap: o.cap } : {};
      const consoleLog = createConsoleLog(session, capOpt);
      const network = createNetworkLog(session, { ...capOpt, spill: spillFor(tabId, keys) });
      const events: TabEvents = { console: consoleLog, network, bytes: () => consoleLog.byteSize() + network.byteSize() };
      const enforce = () => {
        if (events.bytes() <= budget) return;
        for (const { id } of network.residentBodies()) {
          network.spill(id);
          if (events.bytes() <= budget) return;
        }
      };
      const off = network.on("entry", enforce);
      tabs.set(tabId, {
        events,
        keys,
        dispose() {
          off();
          network.dispose();
          consoleLog.dispose();
        },
      });
      return events;
    },
    get: (tabId) => tabs.get(tabId)?.events,
    drop(tabId) {
      const tab = tabs.get(tabId);
      if (tab) release(tabId, tab);
    },
    clear() {
      for (const [id, tab] of [...tabs]) release(id, tab);
      if (!existsSync(opts.dir)) mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
    },
  };
}
