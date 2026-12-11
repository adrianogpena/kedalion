import { TICKET_PATTERN_DEFAULT, validRegex } from "../ext/g3";
import type { TrackedPr } from "../ext/g8";
import { normPodId, podIdOf } from "./pod-id";
import type { LinkPod, Stage, TicketBoard, TicketLink, Unlinked } from "./types";

const regexOf = (pattern: string): RegExp => new RegExp(pattern && validRegex(pattern) ? pattern : TICKET_PATTERN_DEFAULT);

/** The first key in the title (case as given), else in the upper-cased branch; upper-cased; "" when none. */
export function prKey(title: string, branch: string, pattern: string): string {
  const re = regexOf(pattern);
  return (re.exec(title)?.[0] ?? re.exec(branch.toUpperCase())?.[0] ?? "").toUpperCase();
}

/** The first key anywhere in the upper-cased pod name; "" when none. */
export function podKey(name: string, pattern: string): string {
  return regexOf(pattern).exec(name.toUpperCase())?.[0] ?? "";
}

export function prStage(prs: readonly TrackedPr[]): Stage {
  if (!prs.length) return "none";
  const open = prs.filter((p) => p.state === "open");
  if (!open.length) return prs.some((p) => p.state === "merged") ? "ok" : "warn";
  let worst: Stage = "ok";
  for (const p of open) {
    if (p.changesRequested || p.checks.state === "failed") return "fail";
    if (p.draft || p.checks.state === "pending" || (p.reviewDecision !== null && p.reviewDecision !== "APPROVED")) worst = "pending";
  }
  return worst;
}

export function podsStage(pods: readonly LinkPod[]): Stage {
  if (!pods.length) return "none";
  const healthy = pods.filter((p) => p.healthy).length;
  return healthy === pods.length ? "ok" : healthy === 0 ? "fail" : "warn";
}

function push<T>(m: Map<string, T[]>, key: string, v: T): void {
  const list = m.get(key);
  if (list) list.push(v);
  else m.set(key, [v]);
}

/** Links by ticket id. `unlinked` excludes ignored and review-only keys; `unlinkedKeys` is every unlinked key (for pruning `ignored`). */
export function linkTickets(
  board: TicketBoard,
  prs: readonly TrackedPr[],
  pods: readonly LinkPod[],
  pattern: string,
): { links: Record<string, TicketLink>; unlinked: Unlinked[]; unlinkedKeys: string[] } {
  const prsBy = new Map<string, TrackedPr[]>();
  for (const pr of prs) {
    const key = prKey(pr.title, pr.branch, pattern);
    if (key) push(prsBy, key, pr);
  }
  const podsBy = new Map<string, LinkPod[]>();
  for (const pod of pods) {
    const key = podKey(pod.name, pattern);
    if (key) push(podsBy, key, pod);
  }

  const links: Record<string, TicketLink> = {};
  const known = new Set<string>();
  const manualIds = new Set<string>();
  for (const t of board.tickets) {
    for (const id of t.podLinks) manualIds.add(normPodId(id));
    for (const k of [t.key, ...t.aliases]) known.add(k.toUpperCase());
  }
  for (const t of board.tickets) {
    const own = [...new Set([t.key, ...t.aliases].map((k) => k.toUpperCase()))];
    const linkedPrs = [...new Set(own.flatMap((k) => prsBy.get(k) ?? []))];
    const autoPods = [...new Set(own.flatMap((k) => podsBy.get(k) ?? []))];
    const links_ = new Set(t.podLinks.map(normPodId));
    const manualPods = pods.filter((p) => links_.has(podIdOf(p)) && !autoPods.includes(p));
    const branches = [...new Set(linkedPrs.map((p) => p.branch).filter(Boolean))];
    links[t.id] = {
      prs: linkedPrs,
      autoPods,
      manualPods,
      branches,
      stages: { branch: branches.length ? "ok" : "none", pr: prStage(linkedPrs), pods: podsStage([...autoPods, ...manualPods]) },
    };
  }

  const ignored = new Set(board.ignored.map((k) => k.toUpperCase()));
  const unlinked: Unlinked[] = [];
  const unlinkedKeys: string[] = [];
  for (const key of new Set([...prsBy.keys(), ...podsBy.keys()])) {
    if (known.has(key)) continue;
    unlinkedKeys.push(key);
    if (ignored.has(key)) continue;
    const kp = prsBy.get(key) ?? [];
    const scopes = [...new Set(kp.map((p) => p.scope).filter((s): s is NonNullable<TrackedPr["scope"]> => !!s))];
    const kpods = (podsBy.get(key) ?? []).filter((p) => !manualIds.has(podIdOf(p)));
    if (scopes.length > 0 && scopes.every((s) => s === "review") && kpods.length === 0) continue;
    unlinked.push({ key, scopes, prs: kp, pods: kpods });
  }
  return { links, unlinked, unlinkedKeys };
}
