type Kid = Node | string | false | null | undefined;

/** Tiny element builder: attributes as strings, children as nodes or text. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const kid of kids) if (kid !== false && kid != null && kid !== "") el.append(kid);
  return el;
}

export const chip = (text: string, tone = ""): HTMLElement => h("span", { class: "nc-chip", ...(tone ? { "data-tone": tone } : {}) }, text);

export const dot = (tone: string): HTMLElement => h("span", { class: "nc-dot", ...(tone ? { "data-tone": tone } : {}) });

export const clear = (el: Element): void => {
  while (el.firstChild) el.removeChild(el.firstChild);
};

export function hint(title: string, text = ""): HTMLElement {
  return h("div", { class: "gj-hint" }, h("b", {}, title), text && h("span", { class: "gj-muted" }, text));
}

export const meta = (...spans: (string | false | null | undefined | Node)[]): HTMLElement =>
  h("div", { class: "nc-mrow-meta" }, ...spans.map((s) => (s && typeof s === "string" ? h("span", {}, s) : s)));

/** A list row: `button.nc-mrow` with a name, a meta line and trailing chips. */
export function mrow(opts: { name: string; lead?: Node | string | false; meta?: HTMLElement; trail?: (Node | false | null | undefined)[]; compact?: boolean; onClick: () => void; attrs?: Record<string, string> }): HTMLElement {
  const b = h(
    "button",
    { type: "button", class: "nc-mrow", ...(opts.compact ? { "data-compact": "" } : {}), ...opts.attrs },
    opts.lead,
    h("div", { class: "nc-mrow-main" }, h("span", { class: "nc-mrow-name" }, opts.name), opts.meta),
    ...(opts.trail ?? []),
  );
  b.addEventListener("click", () => opts.onClick());
  return h("li", {}, b);
}

export const rows = (...items: HTMLElement[]): HTMLElement => h("ul", { class: "nc-mrows" }, ...items);

export function openUrl(url: string): void {
  if (url) globalThis.window?.open(url, "_blank", "noopener");
}

export function copyText(text: string): void {
  void (globalThis.navigator?.clipboard?.writeText(text) ?? Promise.resolve()).catch(() => {});
}

export const cfgList = (v: unknown, fallback: readonly string[]): string[] => (Array.isArray(v) ? v.map(String) : [...fallback]);

export const cfgStr = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);

export const errText = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

const MIN = 60_000;

/** "12 min", "3 h", "2 d" since `iso`; empty for an unusable date. */
export function ago(iso: string | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return "";
  const diff = Math.max(0, now - t);
  if (diff < MIN) return "now";
  if (diff < 60 * MIN) return `${Math.floor(diff / MIN)} min`;
  if (diff < 24 * 60 * MIN) return `${Math.floor(diff / (60 * MIN))} h`;
  return `${Math.floor(diff / (24 * 60 * MIN))} d`;
}

/** "3m 12s" from milliseconds. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}
