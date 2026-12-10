import type { CdpSession } from "@kedalion/cdp";
import { browserError } from "../../ext/g1";
import { callKd } from "../../ext/g6";
import {
  ambiguousMessage,
  badRefMessage,
  type Candidate,
  isRef,
  matchCandidates,
  notActionableMessage,
  notFoundMessage,
  unknownRefMessage,
  unknownTargetMessage,
} from "../../ext/g7";
import { sleep } from "../common/session";

export interface Located {
  ref: string;
  desc: string;
  objectId?: string;
}

export type LocateKind = "click" | "field" | "icon" | "text";

export interface TargetLookup {
  get(origin: string, name: string): { text?: string | null | undefined; selector?: string | null | undefined; label?: string | null | undefined } | undefined;
}

export interface LocateOpts {
  scope?: string;
  field?: boolean;
  kind?: LocateKind;
  /** Saved names of `target=`; without it a `target` locator is unknown. */
  targets?: TargetLookup;
  /** Ref to leave out of the candidates (the control whose options are searched). */
  exclude?: string;
}

interface Cand {
  i: number;
  tag: string;
  text: string;
  texts: string[];
  x: number;
  y: number;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}...` : t);
const q = (v: unknown): string => JSON.stringify(v ?? null);

export const candDesc = (c: Cand): string => `${c.tag} "${cut(c.text, 60)}"`;

/** Candidates of one kind for matchCandidates; `ref` holds the index until the refs are fetched. */
export async function candidatesOf(session: CdpSession, kind: LocateKind, scope: string | undefined, exclude?: string): Promise<{ cands: Cand[]; list: Candidate[] }> {
  const cands = (await callKd<Cand[]>(session, `kd.cands(${q(kind)}, ${q(scope)}, ${q(exclude)})`)) ?? [];
  const list: Candidate[] = cands.map((c) => ({ ref: String(c.i), desc: candDesc(c), texts: c.texts?.length ? c.texts : [c.text] }));
  return { cands, list };
}

export const refsOf = async (session: CdpSession, idx: number[]): Promise<string[]> => (idx.length ? ((await callKd<string[]>(session, `kd.refs(${q(idx)})`)) ?? []) : []);

async function describe(session: CdpSession, ref: string): Promise<Located> {
  const info = await callKd<{ desc: string } | null>(session, `kd.info(${q(ref)})`);
  return { ref, desc: info?.desc ?? ref };
}

async function targetFill(session: CdpSession, by: Record<string, unknown>, targets?: TargetLookup): Promise<Record<string, unknown>> {
  const name = str(by.target);
  if (!name) return by;
  const origin = (await callKd<string>(session, "location.origin")) ?? "";
  const t = targets?.get(origin, name);
  if (!t) throw browserError("not_found", unknownTargetMessage(name, origin));
  if (str(by.ref) || str(by.selector) || str(by.text) || str(by.label) || str(by.icon) || str(by.row)) return by;
  return { ...by, ...(t.text ? { text: t.text } : {}), ...(t.selector ? { selector: t.selector } : {}), ...(t.label ? { label: t.label } : {}) };
}

/** text | ref | selector | label | target | x/y, with optional scope; throws not_found / ambiguous / invalid_args. */
export async function locate(session: CdpSession, by: Record<string, unknown>, opts: LocateOpts = {}): Promise<Located> {
  const loc = await targetFill(session, by, opts.targets);
  const scope = opts.scope ?? str(loc.scope);
  const ref = str(loc.ref);
  if (ref) {
    if (!isRef(ref)) throw browserError("invalid_args", badRefMessage(ref));
    if (!(await callKd<boolean>(session, `!!kd.byRef(${q(ref)})`))) throw browserError("not_found", unknownRefMessage(ref));
    return describe(session, ref);
  }
  const selector = str(loc.selector);
  if (selector) {
    const r = await callKd<{ ref?: string; error?: string }>(session, `kd.findSelector(${q(selector)})`);
    if (!r?.ref) throw browserError("not_found", r?.error ?? `No element matches selector "${selector}".`);
    return describe(session, r.ref);
  }
  const row = str(loc.row);
  if (row) {
    const r = await callKd<{ ref?: string; error?: string }>(session, `kd.cellOf(${q(str(loc.grid) ?? scope)}, ${q(row)}, ${q(str(loc.col))})`);
    if (!r?.ref) throw browserError("not_found", r?.error ?? `No grid cell matches "${row}".`);
    return describe(session, r.ref);
  }
  const icon = str(loc.icon);
  const query = icon ?? str(loc.label) ?? str(loc.text);
  if (!query) throw browserError("invalid_args", "Pass ref, selector, text, label, icon, row or target.");
  const kind: LocateKind = icon ? "icon" : (opts.kind ?? (opts.field ? "field" : "click"));
  const tries: LocateKind[] = icon ? ["icon"] : kind === "click" ? ["click", "text"] : [kind];
  for (const k of tries) {
    const { list } = await candidatesOf(session, k, scope, opts.exclude);
    const m = matchCandidates(query, list);
    if (!m) continue;
    const idx = m.hits.map((h) => Number(h.ref));
    if (m.hits.length > 1) {
      const same = m.hits.length <= 8 && kind === "click" && !icon && (await callKd<boolean>(session, `kd.sameLink(${q(idx)})`));
      if (same) return describe(session, (await refsOf(session, [idx[0]!]))[0]!);
      if (!(opts.exclude && k === "text")) {
        const refs = await refsOf(session, idx.slice(0, 8));
        const shown = m.hits.map((h, n) => ({ ref: refs[n] ?? h.ref, desc: h.desc }));
        throw browserError("ambiguous", ambiguousMessage(query, m.tier, shown));
      }
    }
    const hit = idx[idx.length - 1]!;
    return describe(session, (await refsOf(session, [hit]))[0]!);
  }
  throw browserError("not_found", notFoundMessage(query, scope));
}

/** The element left the page between locate and probe (a redraw). */
export class ElementGone extends Error {}

/** Polls every 100 ms until visible, uncovered and still; throws not_actionable after timeoutMs. */
export async function waitActionable(session: CdpSession, el: Located, timeoutMs: number): Promise<{ x: number; y: number }> {
  const deadline = Date.now() + timeoutMs;
  let reason = "not visible";
  for (;;) {
    const p = await callKd<{ ok?: boolean; gone?: boolean; reason?: string; x?: number; y?: number }>(session, `kd.probe(${q(el.ref)})`);
    if (p?.gone) throw new ElementGone(`Element ${el.ref} is no longer in the page`);
    if (p?.ok) return { x: p.x ?? 0, y: p.y ?? 0 };
    reason = p?.reason ?? reason;
    if (Date.now() >= deadline) break;
    await sleep(100);
  }
  throw browserError("not_actionable", notActionableMessage(el.desc, reason, timeoutMs));
}

/** waitActionable; an element replaced by a redraw is located again (not for refs), up to 3 times with 250 ms pauses. */
export async function actionableFor(
  session: CdpSession,
  by: Record<string, unknown>,
  opts: LocateOpts,
  first: Located,
  timeoutMs: number,
): Promise<{ el: Located; p: { x: number; y: number } }> {
  let el = first;
  for (let i = 0; ; i++) {
    try {
      return { el, p: await waitActionable(session, el, timeoutMs) };
    } catch (e) {
      if (!(e instanceof ElementGone) || str(by.ref) || i >= 3) {
        if (e instanceof ElementGone) throw browserError("not_found", unknownRefMessage(el.ref));
        throw e;
      }
      await sleep(250);
      el = await locate(session, by, opts);
    }
  }
}
