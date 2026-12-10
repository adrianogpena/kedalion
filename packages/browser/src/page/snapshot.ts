export interface PageImage {
  ref: string;
  name: string;
  alt: string;
  src: string;
  w: number;
  h: number;
  loaded: boolean;
  near?: string;
  link?: string;
  /** A CSS background image, not an <img>. */
  css?: boolean;
}

export interface PageSprite {
  sheet: string;
  name: string;
  count: number;
  cells: Array<{ ref: string; name: string; pos: string; w: number; h: number }>;
}

export interface PageImages {
  images: PageImage[];
  sprites: PageSprite[];
}

export interface PageGrid {
  name: string;
  headers: string[];
  rows: string[][];
  cols: number;
}

export interface PageSnapshot {
  title: string;
  url: string;
  headings: Array<{ level: number; text: string }>;
  links: Array<{ text: string; href: string }>;
  fields: Array<{ tag: string; type?: string; name?: string; label?: string; value?: string; selector: string; ref?: string }>;
  clickable?: Array<{ ref: string; tag: string; text: string; state?: string; sig?: string; pos?: { x: number; y: number } }>;
  grids?: PageGrid[];
  /** Ids of grids left out by minRows. */
  gridsSkipped?: string[];
  images?: PageImages;
  /** Name of the bot check covering the page (Cloudflare, hCaptcha), if any. */
  challenge?: string;
  text: string;
}

export const DEFAULT_SNAPSHOT_CHARS = 8000;
export const MIN_SNAPSHOT_CHARS = 200;
export const MAX_SNAPSHOT_CHARS = 19000;
export const DEFAULT_LINK_LIMIT = 30;
export const DEFAULT_CLICKABLE_LIMIT = 60;
/** Similar clickables (same tag and class) shown in a full snapshot before folding. */
export const CLICKABLE_GROUP_PREVIEW = 6;
/** Images shown in a full snapshot; section=images shows DEFAULT_LINK_LIMIT per page. */
export const DEFAULT_IMAGE_PREVIEW = 8;

export type SnapshotSection = "headings" | "fields" | "clickable" | "links" | "images" | "grid" | "text";
export const SNAPSHOT_SECTIONS: readonly SnapshotSection[] = ["headings", "fields", "clickable", "links", "images", "grid", "text"];

export interface RenderOptions {
  maxChars: number;
  /** One of SNAPSHOT_SECTIONS; default all. */
  section?: string;
  /** Cap of the Clickable, Links and Images lists. */
  limit?: number;
  /** Items to skip in the Clickable, Links and Images lists. */
  offset?: number;
  /** Carried for the caller; the in-page `kd.grids` applies it. */
  minRows?: number;
}

/** 200..19000, default 8000. */
export function clampMaxChars(n?: number): number {
  if (n === undefined || !Number.isFinite(n)) return DEFAULT_SNAPSHOT_CHARS;
  return Math.min(MAX_SNAPSHOT_CHARS, Math.max(MIN_SNAPSHOT_CHARS, Math.trunc(n)));
}

const tsvLine = (cells: string[]) => cells.map((c) => c.replace(/[\t\r\n]+/g, " ")).join("\t");

/** Grids and tables as TSV: a title line, the header row, then the rows rendered in the page. */
export function renderGrids(grids: PageGrid[], maxChars = DEFAULT_SNAPSHOT_CHARS, skipped: string[] = []): string {
  const note = skipped.length
    ? `\n\n(${skipped.length} grid${skipped.length === 1 ? "" : "s"} with fewer rows than minRows left out: ${skipped.slice(0, 12).join(", ")}${skipped.length > 12 ? ", ..." : ""}; minRows=1 or scope=<id> shows them)`
    : "";
  if (!grids.length) return `No grid or table found; pass scope=<selector or text> of its container.${note}`;
  const out: string[] = [];
  let left = maxChars;
  for (const g of grids) {
    const lines = [`Grid ${g.name} (${g.rows.length} rows x ${g.cols} cols)`, ...(g.headers.length ? [tsvLine(g.headers)] : [])];
    for (let i = 0; i < g.rows.length; i++) {
      const line = tsvLine(g.rows[i]!);
      if (left < line.length + 1) {
        lines.push(`... +${g.rows.length - i} more rows not shown; pass a smaller scope or raise maxChars`);
        break;
      }
      left -= line.length + 1;
      lines.push(line);
    }
    out.push(lines.join("\n"));
  }
  return out.join("\n\n") + note;
}

export const challengeNote = (name: string) =>
  `Bot check: the page shows a ${name} check, not its content. Ask the user to complete it in the Browser view, then browser_wait_for idle=true and snapshot again.`;

const heading = (h: PageSnapshot["headings"][number]) => `${"#".repeat(Math.min(Math.max(h.level, 1), 6))} ${h.text}`;
const field = (f: PageSnapshot["fields"][number]) =>
  `- ${f.tag}${f.type ? `[${f.type}]` : ""} ${f.label || f.name || ""} ${f.selector}${f.value !== undefined ? ` = ${JSON.stringify(f.type?.toLowerCase() === "password" && f.value ? "***" : f.value)}` : ""}${f.ref ? ` ${f.ref}` : ""}`.replace(
    / {2,}/g,
    " ",
  );
const link = (l: PageSnapshot["links"][number]) => `- ${l.text || "(no text)"} -> ${l.href}`;
const clickable = (c: NonNullable<PageSnapshot["clickable"]>[number]) =>
  `- ${c.ref} <${c.tag}> ${c.text || "(no text)"}${c.pos ? ` at ${c.pos.x},${c.pos.y}` : ""}${c.state ? ` [${c.state}]` : ""}`;
export const imageLine = (i: PageImage) =>
  `- ${i.ref} ${i.name}${i.alt && i.alt !== i.name.replace(/_/g, " ") ? ` "${i.alt}"` : ""} ${i.w && i.h ? `${i.w}x${i.h}` : "?x?"}${i.css ? " [css]" : ""}${i.loaded ? "" : " [not loaded]"}${i.near ? ` near "${i.near}"` : ""} -> ${i.src}${i.link && i.link !== i.src ? ` (links to ${i.link})` : ""}`;
export const spriteLine = (s: PageSprite, cells = 6) =>
  `- sprite ${s.name}: ${s.count} cells${s.cells[0] ? ` (${s.cells[0].w}x${s.cells[0].h})` : ""}, e.g. ${s.cells
    .slice(0, cells)
    .map((c) => `${c.ref} ${c.name || "?"} @ ${c.pos}`)
    .join(", ")} -> ${s.sheet}`;

/**
 * Renders the snapshot as text within the budget, pruned by priority: title and url, headings,
 * form fields, clickable elements, links, images, then the visible text takes what is left.
 * Clickable, Links and Images are capped by `limit` and paged by `offset`.
 */
export function renderSnapshot(s: PageSnapshot, options: RenderOptions): string {
  const maxChars = options.maxChars;
  const only = options.section as SnapshotSection | undefined;
  const wanted = (x: SnapshotSection) => !only || only === x;
  const offset = Math.max(options.offset ?? 0, 0);
  const head = `Title: ${s.title}\nURL: ${s.url}${s.challenge ? `\n${challengeNote(s.challenge)}` : ""}`;
  let left = maxChars - head.length - 140;
  const sections = new Map<string, { lines: string[]; more: string }>();
  const add = <T>(key: SnapshotSection, title: string, all: T[] | undefined, render: (t: T) => string, cap?: number, moreHint?: string) => {
    if (!wanted(key) || !all?.length) return;
    const from = cap === undefined ? 0 : offset;
    const slice = all.slice(from, cap === undefined ? undefined : from + cap);
    left -= title.length + 2;
    const lines: string[] = [];
    for (const item of slice) {
      const line = render(item);
      if (left < line.length + 1) break;
      left -= line.length + 1;
      lines.push(line);
    }
    const rest = all.length - from - lines.length;
    const next = from + lines.length;
    const hint =
      lines.length === 0 && slice.length > 0
        ? `the budget is used up, raise maxChars (now ${maxChars}) or pass section=${key}`
        : (moreHint ?? `pass offset=${next}${cap === undefined ? "" : " (limit sets the page size)"}`);
    sections.set(title, { lines, more: rest > 0 ? `... +${rest} more not shown; ${hint}` : "" });
  };
  add("headings", "Headings", s.headings, heading);
  add("fields", "Form fields", s.fields, field);
  let clicks = s.clickable;
  let folded = "";
  if (!only && clicks) {
    const seen = new Map<string, number>();
    const hidden = new Map<string, number>();
    clicks = clicks.filter((c) => {
      if (!c.sig) return true;
      const n = (seen.get(c.sig) ?? 0) + 1;
      seen.set(c.sig, n);
      if (n <= CLICKABLE_GROUP_PREVIEW) return true;
      hidden.set(c.sig, (hidden.get(c.sig) ?? 0) + 1);
      return false;
    });
    const total = [...hidden.values()].reduce((a, b) => a + b, 0);
    if (total) folded = `... ${total} similar items folded (${[...hidden].map(([k, n]) => `${n} ${k}`).join(", ")}); pass section=clickable (with scope) to list them all`;
  }
  add("clickable", "Clickable", clicks, clickable, options.limit ?? DEFAULT_CLICKABLE_LIMIT);
  if (folded) {
    const sec = sections.get("Clickable");
    if (sec) sec.more = [sec.more, folded].filter(Boolean).join("\n");
    else sections.set("Clickable", { lines: [], more: folded });
  }
  add("links", "Links", s.links, link, options.limit ?? DEFAULT_LINK_LIMIT);
  if (only === "grid" && s.grids) return `Title: ${s.title}\nURL: ${s.url}\n\n${renderGrids(s.grids, maxChars, s.gridsSkipped)}`;
  const imgs: Array<PageImage | PageSprite> = [...(s.images?.sprites ?? []), ...(s.images?.images ?? [])];
  add(
    "images",
    "Images",
    imgs,
    (x) => ("sheet" in x ? spriteLine(x) : imageLine(x)),
    only === "images" ? (options.limit ?? DEFAULT_LINK_LIMIT) : DEFAULT_IMAGE_PREVIEW,
    only === "images" ? undefined : "pass section=images for all",
  );

  const parts = [head];
  for (const title of ["Headings", "Form fields", "Clickable", "Links", "Images"]) {
    const x = sections.get(title);
    if (!x) continue;
    parts.push(`${title}:\n${[...x.lines, ...(x.more ? [x.more] : [])].join("\n")}`);
  }
  const room = Math.max(0, left - "Text:\n".length - 1);
  if (wanted("text") && s.text && room > 20) parts.push(`Text:\n${s.text.length > room ? `${s.text.slice(0, room - 3)}...` : s.text}`);
  return parts.join("\n\n");
}
