import type { CdpSession } from "@kedalion/cdp";
import type { AnyTool } from "@kedalion/core";
import { z } from "zod";
import { type BrowserStores, browserError } from "../../ext/g1";
import { callKd } from "../../ext/g6";
import { assertLearningAllowed } from "../../ext/g10";
import { pageOrigin } from "../../knowledge/sites";
import { matchCandidates } from "../../ext/g7";
import type { BrowserService, PageToolDeps } from "../../types";
import { callerOf, clampInt, pageSession, sleep } from "../common/session";
import { ptool } from "../common/tool";
import { withEffect } from "./effect";
import { insertText, KEY_NAMES, mouseClick, type ParsedKey, parseKey, pressKey, touchesClipboard } from "./input";
import { actionableFor, candidatesOf, ElementGone, locate, type Located, type LocateOpts, refsOf, type TargetLookup, waitActionable } from "./locate";

let targetStore: BrowserStores["targets"] | undefined;
let knowledgeSites: () => readonly string[] = () => [];
let resolveKnowledgeKey: (url: string) => string = (url) => pageOrigin(url) ?? url;
/** The saved-target store of g1 (`createBrowserStores(db).targets`); g17 sets it before the tools run. `resolve` maps a page URL to its knowledge key (profile or origin). */
export function setTargetStore(store: BrowserStores["targets"] | undefined, sites?: () => readonly string[], resolve?: (url: string) => string): void {
  targetStore = store;
  knowledgeSites = sites ?? (() => []);
  resolveKnowledgeKey = resolve ?? ((url) => pageOrigin(url) ?? url);
}
const lookup: TargetLookup = {
  get: (origin, name) => {
    if (!targetStore) throw browserError("browser_unavailable", "The target store is not available");
    return targetStore.get(origin, name);
  },
};

const TAB = z.string().optional().describe("Tab id from browser_tabs; default your own most recent tab.");
const TIMEOUT = z.number().optional().describe("Wait for the element to be visible, uncovered and still, in ms (100..60000), default 5000.");
const REF = z.string().optional().describe("Ref (e1..) from browser_snapshot; valid until the next snapshot or navigation.");
const SELECTOR = z.string().optional().describe("CSS selector.");
const TARGET = z.string().optional().describe("Name saved with browser_target for this site.");
const SCOPE = z.string().optional().describe("Only look inside this container (CSS selector or its text), e.g. #isc_BC.");
const GRID = z.string().optional().describe("Grid container (CSS selector or text) used with row or cell.");
const COL = z.string().optional().describe("Column header: use the cell of this column in the row.");
const LABEL = z.string().optional().describe("Label, placeholder, aria-label or nearest preceding text of the field.");

const timeoutOf = (v: unknown): number => clampInt(v, 100, 60_000, 5000);
const q = (v: unknown): string => JSON.stringify(v ?? null);
const given = (...v: unknown[]): boolean => v.some((x) => typeof x === "string" && x !== "");

function keyOf(spec: string): ParsedKey {
  const k = parseKey(spec);
  if (!k) throw browserError("invalid_args", `Unknown key "${spec}". Valid names: ${KEY_NAMES.join(", ")}; join modifiers with +, e.g. Control+A.`);
  return k;
}

async function press(service: BrowserService, session: CdpSession, k: ParsedKey): Promise<void> {
  await pressKey(session, k);
  if (touchesClipboard(k)) service.scheduleClipboardSync();
}

async function clickAt(service: BrowserService, session: CdpSession, p: { x: number; y: number }): Promise<void> {
  await mouseClick(session, p);
  service.scheduleClipboardSync();
}

const descOf = async (session: CdpSession, ref: string): Promise<string> => (await callKd<{ desc: string } | null>(session, `kd.info(${q(ref)})`))?.desc ?? ref;

export function createActTools(_deps: PageToolDeps): AnyTool[] {
  const click = ptool({
    name: "browser_click",
    title: "Click an element",
    description:
      "Click an element by text (visible text, exact match preferred, else contains; also finds td/div/span buttons), icon (icon-only buttons such as + and -, with scope), row (the cell with this text in a grid, with grid=<container>, optionally col=<header>), ref (from browser_snapshot), selector, saved target, or a viewport point (x, y). Scrolls into view and waits until visible, uncovered and still. An ambiguous text lists the candidates. Returns what changed. newTab=true opens the link in a new background tab instead (the current page stays) and returns the new tab id.",
    input: z.object({
      tab: TAB,
      text: z.string().optional().describe("Visible text of the element."),
      icon: z.string().optional().describe("Icon-only control by its icon name (image file name, alt or title, e.g. plus); narrow with scope."),
      row: z.string().optional().describe("With grid (or scope): the cell whose text is this, in a grid or table row."),
      grid: GRID,
      col: COL,
      ref: REF,
      selector: SELECTOR,
      target: TARGET,
      scope: SCOPE,
      x: z.number().optional(),
      y: z.number().optional(),
      newTab: z.boolean().optional().describe("Open the link in a new background tab instead of clicking."),
      timeoutMs: TIMEOUT,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const hasPoint = a.x !== undefined && a.y !== undefined;
      if (!hasPoint && !given(a.text, a.icon, a.row, a.ref, a.selector, a.target)) {
        throw browserError("invalid_args", "Pass text, icon, row, ref, selector, target, or both x and y.");
      }
      if (a.newTab && hasPoint) throw browserError("invalid_args", "newTab needs text, ref, selector or target, not x/y.");
      const { rec, session, service } = await pageSession(ctx, a.tab, "act");
      const timeoutMs = timeoutOf(a.timeoutMs);
      const by = { text: a.text, icon: a.icon, row: a.row, grid: a.grid, col: a.col, ref: a.ref, selector: a.selector, target: a.target, scope: a.scope };
      const opts: LocateOpts = { kind: a.icon ? "icon" : "click", targets: lookup, ...(a.scope ? { scope: a.scope } : {}) };
      if (a.newTab) {
        const el = await locate(session, by, opts);
        const href = await callKd<string | null>(
          session,
          `(() => { const el = kd.byRef(${q(el.ref)}); const l = el && (el.closest('a[href]') || el.querySelector('a[href]')); return l ? l.href : null; })()`,
        );
        if (!href || href.startsWith("javascript:")) throw browserError("invalid_args", `${el.desc} is not a link; click it without newTab.`);
        const { tab, reused } = await service.openTab(callerOf(ctx), href, { activate: false, newTab: true, openedBy: "mcp" });
        return `Opened ${href} in background tab ${tab.id}${reused ? " (tab limit reached: reused the least recently used unpinned tab)" : ""} (pass tab=${tab.id} to work in it)`;
      }
      return withEffect(service, rec, session, async () => {
        if (hasPoint) {
          await clickAt(service, session, { x: a.x!, y: a.y! });
          return `Clicked ${a.x},${a.y}`;
        }
        const first = await locate(session, by, opts);
        const { el, p } = await actionableFor(session, by, opts, first, timeoutMs);
        await clickAt(service, session, p);
        return `Clicked ${el.ref} ${el.desc}`;
      });
    },
  });

  const type = ptool({
    name: "browser_type",
    title: "Type into a field",
    description:
      "Focus a field (ref, selector, label, saved target), replace its content with text (empty text clears it), optionally press Enter (submit) or one key or chord (key: Tab, Escape, ArrowDown, Enter, Control+A, Shift+Tab). text may be omitted when key is given; with no field the key goes to the focused element. cell=<text> (with grid=<container>, optionally col=<header>) clicks that grid cell first and types into the editor that appears, for SmartGWT grids whose editor id changes on every click. Returns what changed.",
    input: z.object({
      tab: TAB,
      text: z.string().optional().describe("Text to type; replaces the content."),
      key: z.string().optional().describe("One key or chord pressed after the text: Tab, Escape, ArrowDown, Enter, Control+A, Shift+Tab."),
      label: LABEL,
      ref: REF,
      selector: SELECTOR,
      target: TARGET,
      cell: z.string().optional().describe("Text of the grid cell to edit: it is clicked and the editor that appears gets the text."),
      grid: GRID,
      col: COL,
      scope: SCOPE,
      submit: z.boolean().optional().describe("Press Enter after typing."),
      timeoutMs: TIMEOUT,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (a.text === undefined && a.key === undefined) throw browserError("invalid_args", "Pass text, key, or both.");
      const key = a.key !== undefined ? keyOf(a.key) : undefined;
      const hasTarget = given(a.ref, a.selector, a.label, a.cell, a.target);
      if (!hasTarget && a.text !== undefined) throw browserError("invalid_args", "Pass ref, selector, label, cell or target.");
      const { rec, session, service } = await pageSession(ctx, a.tab, "act");
      const timeoutMs = timeoutOf(a.timeoutMs);
      return withEffect(service, rec, session, async () => {
        let where = "the focused element";
        if (hasTarget) {
          let ref: string;
          let desc: string;
          if (a.cell) {
            const by = { row: a.cell, grid: a.grid, col: a.col, scope: a.scope };
            const opts: LocateOpts = { kind: "click", targets: lookup, ...(a.scope ? { scope: a.scope } : {}) };
            const { el, p } = await actionableFor(session, by, opts, await locate(session, by, opts), timeoutMs);
            await clickAt(service, session, p);
            let ed: { ref?: string; error?: string } | null = null;
            for (let k = 0; k < 8; k++) {
              await sleep(150);
              ed = await callKd<{ ref?: string; error?: string }>(session, `kd.editor(${q(el.ref)})`);
              if (ed?.ref) break;
              if (k === 3) await clickAt(service, session, p);
            }
            if (!ed?.ref) throw browserError("not_found", ed?.error ?? "No editor appeared");
            ref = ed.ref;
            desc = await descOf(session, ref);
          } else {
            const by = { ref: a.ref, selector: a.selector, label: a.label, target: a.target, scope: a.scope };
            const opts: LocateOpts = { kind: "field", targets: lookup, ...(a.scope ? { scope: a.scope } : {}) };
            const { el } = await actionableFor(session, by, opts, await locate(session, by, opts), timeoutMs);
            ref = el.ref;
            desc = el.desc;
          }
          await callKd(session, `kd.focus(${q(ref)}, true)`);
          if (a.text !== undefined) await insertText(session, a.text);
          where = `${ref} ${desc}`;
        }
        const pressed: string[] = [];
        if (a.submit) {
          await press(service, session, keyOf("Enter"));
          pressed.push("Enter");
        }
        if (key && a.key !== undefined) {
          await press(service, session, key);
          pressed.push(a.key);
        }
        if (a.text !== undefined) return `Typed into ${where}${pressed.length ? ` and pressed ${pressed.join(" and pressed ")}` : ""}`;
        return `Pressed ${pressed.join(" and ")} on ${where}`;
      });
    },
  });

  const fill = ptool({
    name: "browser_fill",
    title: "Fill a field",
    description: "Focus a field (ref, selector, label or saved target), select all, replace it with value, fire input and change events, and return the final value.",
    input: z.object({ tab: TAB, value: z.string(), label: LABEL, ref: REF, selector: SELECTOR, target: TARGET, scope: SCOPE, timeoutMs: TIMEOUT }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (!given(a.ref, a.selector, a.label, a.target)) throw browserError("invalid_args", "Pass ref, selector, label or target.");
      const { rec, session, service } = await pageSession(ctx, a.tab, "act");
      const by = { ref: a.ref, selector: a.selector, label: a.label, target: a.target, scope: a.scope };
      const opts: LocateOpts = { kind: "field", targets: lookup, ...(a.scope ? { scope: a.scope } : {}) };
      return withEffect(service, rec, session, async () => {
        const { el } = await actionableFor(session, by, opts, await locate(session, by, opts), timeoutOf(a.timeoutMs));
        await callKd(session, `kd.focus(${q(el.ref)}, true)`);
        await insertText(session, a.value);
        const final = await callKd<string>(session, `kd.finishInput(${q(el.ref)}, ${q(a.value)})`);
        return `Filled ${el.ref} ${el.desc}; value now ${JSON.stringify(final ?? "")}`;
      });
    },
  });

  const select = ptool({
    name: "browser_select",
    title: "Choose a dropdown option",
    description:
      "Choose option (by text) in a dropdown found by label, ref, selector or saved target. Handles native <select> and custom dropdowns (opens them, including the focus-then-open double click). Returns the chosen value.",
    input: z.object({ tab: TAB, option: z.string().describe("Text of the option."), label: LABEL, ref: REF, selector: SELECTOR, target: TARGET, scope: SCOPE, timeoutMs: TIMEOUT }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (!given(a.ref, a.selector, a.label, a.target)) throw browserError("invalid_args", "Pass ref, selector, label or target.");
      const { rec, session, service } = await pageSession(ctx, a.tab, "act");
      const timeoutMs = timeoutOf(a.timeoutMs);
      const by = { ref: a.ref, selector: a.selector, label: a.label, target: a.target, scope: a.scope };
      const opts: LocateOpts = { kind: "field", targets: lookup, ...(a.scope ? { scope: a.scope } : {}) };
      return withEffect(service, rec, session, () => selectOption(session, service, by, opts, a.option, timeoutMs));
    },
  });

  const expand = ptool({
    name: "browser_expand",
    title: "Expand a tree node",
    description: "Expand a tree node by its text, ref or saved target (clicks its opener icon, or the node itself when it has none). Returns what changed.",
    input: z.object({ tab: TAB, text: z.string().optional().describe("Text of the tree node."), label: LABEL, ref: REF, selector: SELECTOR, target: TARGET, scope: SCOPE, timeoutMs: TIMEOUT }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (!given(a.ref, a.selector, a.text, a.label, a.target)) throw browserError("invalid_args", "Pass text, ref, selector, label or target.");
      const { rec, session, service } = await pageSession(ctx, a.tab, "act");
      const by = { text: a.text, ref: a.ref, selector: a.selector, label: a.label, target: a.target, scope: a.scope };
      const opts: LocateOpts = { kind: "text", targets: lookup, ...(a.scope ? { scope: a.scope } : {}) };
      return withEffect(service, rec, session, async () => {
        const el = await locate(session, by, opts);
        const op = await callKd<{ ref?: string; expanded?: boolean } | null>(session, `kd.opener(${q(el.ref)})`);
        if (op?.expanded) return `${el.ref} is already expanded`;
        const target: Located = op?.ref ? { ref: op.ref, desc: await descOf(session, op.ref) } : el;
        await clickAt(service, session, await waitActionable(session, target, timeoutOf(a.timeoutMs)));
        return `Expanded ${el.ref} ${el.desc}`;
      });
    },
  });

  const target = ptool({
    name: "browser_target",
    title: "Saved control names",
    description:
      "Saved names for controls of one site (stored per origin). set name with text, selector or label; list; remove. browser_click, browser_type, browser_fill, browser_select and browser_expand accept target=<name>.",
    input: z.object({
      tab: TAB,
      action: z.enum(["set", "list", "remove"]),
      name: z.string().optional(),
      text: z.string().optional(),
      selector: z.string().optional(),
      label: z.string().optional(),
      origin: z.string().optional().describe('Default the origin of the tab; for list, "all" shows every origin.'),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (!targetStore) throw browserError("browser_unavailable", "The target store is not available");
      const store = targetStore;
      if (a.action !== "list" && !a.name) throw browserError("invalid_args", "Pass name.");
      let origin = a.origin;
      if (!origin) {
        const { session } = await pageSession(ctx, a.tab, "read");
        origin = (await callKd<string>(session, "location.href")) ?? "";
      }
      if (origin !== "all") origin = resolveKnowledgeKey(origin);
      if (a.action === "list") {
        const rows = origin === "all" ? store.list() : store.list(origin);
        const lines = rows.map((r) => `${r.origin}  ${r.name}: ${JSON.stringify({ ...(r.text ? { text: r.text } : {}), ...(r.selector ? { selector: r.selector } : {}), ...(r.label ? { label: r.label } : {}) })}`);
        return lines.length ? lines.join("\n") : "No saved targets.";
      }
      const name = a.name!;
      if (a.action === "remove") return store.remove(origin, name) ? `Removed ${name} (${origin})` : `No target ${name} for ${origin}`;
      const def = { ...(a.text ? { text: a.text } : {}), ...(a.selector ? { selector: a.selector } : {}), ...(a.label ? { label: a.label } : {}) };
      if (!Object.keys(def).length) throw browserError("invalid_args", "Pass text, selector or label.");
      assertLearningAllowed(knowledgeSites(), origin);
      store.set(origin, name, def);
      return `Saved ${name} for ${origin}: ${JSON.stringify(def)}`;
    },
  });

  return [click, type, fill, select, expand, target] as AnyTool[];
}

async function selectOption(session: CdpSession, service: BrowserService, by: Record<string, unknown>, opts: LocateOpts, option: string, timeout: number): Promise<string> {
  const first = await locate(session, by, opts);
  const info = await callKd<{ tag: string } | null>(session, `kd.info(${q(first.ref)})`);
  if (info?.tag === "select") {
    const r = await callKd<{ value?: string; error?: string }>(session, `kd.selectNative(${q(first.ref)}, ${q(option)})`);
    if (!r || r.error) throw browserError("not_found", r?.error ?? `Option "${option}" not found in ${first.ref}`);
    return `Selected ${JSON.stringify(r.value)} in ${first.ref}`;
  }
  let cur = first;
  let optRef: string | undefined;
  const sig = (c: { tag: string; text: string; x: number; y: number }): string => `${c.tag}|${c.text}|${c.x}|${c.y}`;
  const base = await candidatesOf(session, "text", undefined, cur.ref);
  const baseline = new Set(base.cands.filter((_, n) => matchCandidates(option, [base.list[n]!])).map(sig));
  const findOption = async (): Promise<string | undefined> => {
    const { cands, list } = await candidatesOf(session, "text", undefined, cur.ref);
    const fresh = list.filter((_, n) => !baseline.has(sig(cands[n]!)));
    const m = matchCandidates(option, fresh);
    if (!m) return undefined;
    const idx = m.hits.map((h) => Number(h.ref));
    if (m.hits.length > 1 && m.tier !== "exact") {
      const refs = await refsOf(session, idx.slice(0, 8));
      const lines = m.hits.slice(0, 8).map((h, n) => `${refs[n] ?? h.ref} ${h.desc}`);
      if (m.hits.length > 8) lines.push(`... ${m.hits.length - 8} more`);
      throw browserError("ambiguous", `Option "${option}" is ambiguous (${m.hits.length} ${m.tier} matches); use the exact text:\n${lines.join("\n")}`);
    }
    return (await refsOf(session, [idx[idx.length - 1]!]))[0];
  };
  for (let attempt = 0; attempt < 3 && !optRef; attempt++) {
    if (attempt > 0 && by.ref === undefined) cur = await locate(session, by, opts);
    const got = await actionableFor(session, by, opts, cur, timeout);
    cur = got.el;
    if (attempt < 2) await clickAt(service, session, got.p);
    else {
      const edge = await callKd<{ x: number; y: number }>(
        session,
        `(() => { const r = kd.byRef(${q(cur.ref)}).getBoundingClientRect(); return { x: Math.round(r.right), y: Math.round(r.top + r.height / 2) }; })()`,
      );
      await clickAt(service, session, { x: edge.x + 8, y: edge.y });
    }
    for (let k = 0; k < 6 && !optRef; k++) {
      await sleep(120);
      optRef = await findOption();
    }
  }
  if (!optRef) throw browserError("not_found", `Option "${option}" did not appear after opening ${cur.ref}`);
  for (let i = 0; ; i++) {
    try {
      await clickAt(service, session, await waitActionable(session, { ref: optRef, desc: await descOf(session, optRef) }, timeout));
      break;
    } catch (e) {
      if (!(e instanceof ElementGone) || i >= 3) throw e;
      await sleep(150);
      optRef = (await findOption()) ?? optRef;
    }
  }
  await sleep(200);
  const value = (await callKd<string>(session, `kd.valueOf(${q(cur.ref)})`)) ?? "";
  if (!String(value).toLowerCase().includes(option.toLowerCase())) throw browserError("not_found", `Clicked "${option}" in ${cur.ref} but the value is still ${JSON.stringify(value)}`);
  return `Selected ${JSON.stringify(option)} in ${cur.ref}; value now ${JSON.stringify(value)}`;
}
