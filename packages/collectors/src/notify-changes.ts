import type { ToastInput } from "@kedalion/core";

const MAX_LINES = 3;
/** Most scopes remembered; old configs of edited panels fall out. */
const MAX_SCOPES = 200;

const seen = new Map<string, Map<string, string>>();

export type NotifyFn = (toast: ToastInput) => unknown;

export interface NotifyChangesOptions<T> {
  /** Stable identity of an item. */
  key(item: T): string;
  /** Changes when the item changed in a way worth a toast; a constant notifies only new items. */
  sig(item: T): string;
  title: string;
  /** One line of the toast per new or changed item. */
  line(item: T): string;
  /** Splits the toast by heading: one toast per distinct heading, titled `<title> - <heading>`. `isNew` is true for an item not in the previous call. */
  heading?(item: T, isNew: boolean): string;
  /** Replaces `heading` and `line` when set: the toast lines of one changed item. `prevSig` is undefined for a new item. */
  events?(item: T, prevSig: string | undefined): { heading: string; line: string }[];
  /** Passed on when one toast is about one item (one line); a grouped toast has none. */
  url?(item: T): string | undefined;
  /** The panel kind: a one-item toast with a `url` gets the click scope `panel:<kind>`. */
  panel?: string;
}

const swallow = (fn: () => unknown) => {
  try {
    const r = fn();
    if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch(() => {});
  } catch {
    /* a toast error never reaches the source */
  }
};

/** One toast per heading (titled `<title> - <heading>`), each with up to 3 lines and `and N more`. */
export function notifyLines(
  notify: NotifyFn,
  title: string,
  events: readonly { heading: string; line: string; url?: string }[],
  scope?: string,
): void {
  const groups = new Map<string, { line: string; url?: string }[]>();
  for (const e of events) groups.set(e.heading, [...(groups.get(e.heading) ?? []), { line: e.line, url: e.url }]);
  for (const [h, all] of groups) {
    const lines = all.slice(0, MAX_LINES).map((l) => l.line);
    if (all.length > MAX_LINES) lines.push(`and ${all.length - MAX_LINES} more`);
    const toast: ToastInput = { title: h ? `${title} - ${h}` : title, body: lines.join("\n") };
    const only = all.length === 1 ? all[0]!.url : undefined;
    if (only !== undefined && !only.includes("{{") && scope !== undefined) {
      toast.url = only;
      toast.scope = scope;
    }
    swallow(() => notify(toast));
  }
}

/**
 * Toasts the items that are new or whose `sig` changed since the last call with the same `scope`.
 * The first call of a scope only records the items. `scope` is the source key, so two panels with different settings share no state.
 */
export function notifyChanges<T>(
  notify: NotifyFn | undefined,
  scope: string,
  items: readonly T[],
  o: NotifyChangesOptions<T>,
): void {
  const next = new Map(items.map((i) => [o.key(i), o.sig(i)] as const));
  const prev = seen.get(scope);
  seen.delete(scope);
  seen.set(scope, next);
  while (seen.size > MAX_SCOPES) seen.delete(seen.keys().next().value!);
  if (!prev || !notify) return;
  const changed = items.filter((i) => prev.get(o.key(i)) !== next.get(o.key(i)));
  if (changed.length === 0) return;
  const url = (i: T) => o.url?.(i);
  notifyLines(
    notify,
    o.title,
    changed.flatMap((i) =>
      o.events
        ? o.events(i, prev.get(o.key(i))).map((e) => ({ ...e, url: url(i) }))
        : [{ heading: o.heading ? o.heading(i, !prev.has(o.key(i))) : "", line: o.line(i), url: url(i) }],
    ),
    o.panel === undefined ? undefined : `panel:${o.panel}`,
  );
}

export const resetNotifyChanges = (): void => seen.clear();

/** Sets the remembered signatures of `scope` (item key to sig), so the next call compares against them. */
export function seedChanges(scope: string, previous: Record<string, string>): void {
  seen.delete(scope);
  seen.set(scope, new Map(Object.entries(previous)));
  while (seen.size > MAX_SCOPES) seen.delete(seen.keys().next().value!);
}

/** Forgets `scope` and every `scope|...`; the next call only records. */
export function forgetChanges(scope: string): void {
  for (const k of [...seen.keys()]) if (k === scope || k.startsWith(`${scope}|`)) seen.delete(k);
}
