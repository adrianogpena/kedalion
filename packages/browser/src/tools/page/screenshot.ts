import { join } from "node:path";
import type { CdpSession } from "@kedalion/cdp";
import type { ToolCtx } from "@kedalion/mcp/context";
import { browserError } from "../../ext/g1";
import { describeEval, runtimeEval } from "../../ext/g7";
import { sanitiseFileName, uniquePath } from "../../ext/g4";
import type { BrowserService, TabRecord } from "../../types";
import { writeAtomic } from "../common/files";
import { pageSession, withTimeout } from "../common/session";

export const SHOT_MAX_SIDE = 1600;
export const SHOT_MAX_BYTES = 2 * 1024 * 1024;
const SHOT_TIMEOUT_MS = 15_000;
const PDF_TIMEOUT_MS = 30_000;
const MAX_RETAKES = 3;

export interface ShotArgs {
  tab?: string | undefined;
  fullPage?: boolean | undefined;
  selector?: string | undefined;
  exact?: boolean | undefined;
  clip?: string | undefined;
  scale?: number | undefined;
  pdf?: boolean | undefined;
}

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

const CLIP_ERROR = 'clip must be "x,y,width,height" with a positive width and height.';

export function parseClip(text: string): Area {
  const n = text.trim().split(/[,\s]+/).map(Number);
  if (n.length !== 4 || n.some((v) => !Number.isFinite(v)) || n[2]! <= 0 || n[3]! <= 0) throw browserError("invalid_args", CLIP_ERROR);
  return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! };
}

/** Width and height from the IHDR chunk of a base64 PNG. */
export function pngSize(base64: string): { width: number; height: number } {
  const head = Buffer.from(base64.slice(0, 48), "base64");
  if (head.length < 24) return { width: 0, height: 0 };
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

const base64Bytes = (s: string): number => Math.floor((s.length * 3) / 4) - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0);

const pad = (n: number): string => String(n).padStart(2, "0");

/** Local time `yyyymmdd-hhmmss`. */
export function stampOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function elementBox(session: CdpSession, selector: string, exact: boolean): Promise<Area> {
  const expr = `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const q = el.getBoundingClientRect(); let l = q.left, t = q.top, rt = q.right, b = q.bottom; if (${!exact}) for (const c of el.querySelectorAll('*')) { const r = c.getBoundingClientRect(); if (r.width < 1 || r.height < 1 || getComputedStyle(c).visibility === 'hidden') continue; l = Math.min(l, r.left); t = Math.min(t, r.top); rt = Math.max(rt, r.right); b = Math.max(b, r.bottom); } l += scrollX; t += scrollY; rt += scrollX; b += scrollY; l = Math.max(l, 0); t = Math.max(t, 0); return { x: l, y: t, width: Math.min(rt - l, 6000), height: Math.min(b - t, 6000) }; })()`;
  const d = describeEval(await runtimeEval(session, expr, { returnByValue: true, awaitPromise: false }));
  if (!d.ok) throw browserError("invalid_args", d.text);
  const box = d.value as Area | null | undefined;
  if (!box) throw browserError("not_found", `No element matches ${selector}`);
  return box;
}

async function viewportArea(session: CdpSession): Promise<Area> {
  const m: any = await session.send("Page.getLayoutMetrics");
  const v = m?.cssVisualViewport ?? m?.cssLayoutViewport ?? m?.layoutViewport ?? {};
  return { x: v.pageX ?? 0, y: v.pageY ?? 0, width: v.clientWidth ?? 0, height: v.clientHeight ?? 0 };
}

async function pngShot(session: CdpSession, a: ShotArgs): Promise<{ content: unknown[] }> {
  const scale = Math.min(3, Math.max(0.1, typeof a.scale === "number" && Number.isFinite(a.scale) ? a.scale : 1));
  const clip = a.clip ? parseClip(a.clip) : undefined;
  let area: Area | undefined;
  if (a.selector) {
    const box = await elementBox(session, a.selector, a.exact === true);
    area = clip ? { x: box.x + clip.x, y: box.y + clip.y, width: clip.width, height: clip.height } : box;
  } else if (clip) {
    area = clip;
  } else if (a.fullPage) {
    const m: any = await session.send("Page.getLayoutMetrics");
    const size = m?.cssContentSize ?? m?.contentSize ?? { width: 0, height: 0 };
    area = { x: 0, y: 0, width: size.width, height: size.height };
  }
  const capture = async (s: number): Promise<string> => {
    const params: Record<string, unknown> = { format: "png" };
    if (area) {
      params.clip = { ...area, scale: s };
      params.captureBeyondViewport = true;
    }
    const shot: any = await withTimeout(session.send("Page.captureScreenshot", params), SHOT_TIMEOUT_MS, "The screenshot timed out");
    return String(shot?.data ?? "");
  };
  let current = scale;
  let data = await capture(current);
  let size = pngSize(data);
  let retakes = 0;
  while ((Math.max(size.width, size.height) > SHOT_MAX_SIDE || base64Bytes(data) > SHOT_MAX_BYTES) && retakes < MAX_RETAKES) {
    retakes += 1;
    area ??= await viewportArea(session);
    const long = Math.max(size.width, size.height);
    const factor = retakes === 1 && long > SHOT_MAX_SIDE ? SHOT_MAX_SIDE / long : 0.75;
    current *= factor;
    data = await capture(current);
    size = pngSize(data);
  }
  if (base64Bytes(data) > SHOT_MAX_BYTES) throw browserError("invalid_args", "The image is too large; pass clip or selector.");
  const image = { type: "image", data, mimeType: "image/png" };
  if (retakes === 0) return { content: [image] };
  const text = `Scaled to ${size.width}x${size.height} (page area ${Math.round(area?.width ?? 0)}x${Math.round(area?.height ?? 0)}); pass clip or selector for detail.`;
  return { content: [{ type: "text", text }, image] };
}

function pdfPages(bytes: Buffer): number {
  const n = bytes.toString("latin1").match(/\/Type\s*\/Page(?![s\w])/g)?.length ?? 0;
  return Math.max(1, n);
}

async function pdfShot(service: BrowserService, rec: TabRecord, session: CdpSession, now: number): Promise<string> {
  const r: any = await withTimeout(session.send("Page.printToPDF", { printBackground: true, preferCSSPageSize: true }), PDF_TIMEOUT_MS, "The PDF timed out");
  const bytes = Buffer.from(String(r?.data ?? ""), "base64");
  let host = "";
  try {
    host = new URL(rec.url).host;
  } catch {
    host = "";
  }
  const dir = join(service.downloadsDir(), "kedalion", sanitiseFileName(host || "local"));
  const title = sanitiseFileName((rec.title || "page").trim()).slice(0, 80);
  const path = uniquePath(dir, `${title}-${stampOf(now)}.pdf`);
  await writeAtomic(path, bytes);
  return `Saved PDF ${Math.max(1, Math.round(bytes.length / 1024))} KB, ${pdfPages(bytes)} pages to ${path}`;
}

export async function screenshot(ctx: ToolCtx, a: ShotArgs, now: number): Promise<unknown> {
  if (a.pdf && (a.selector || a.clip)) throw browserError("invalid_args", "pdf cannot be combined with selector or clip");
  if (a.clip) parseClip(a.clip);
  const { rec, session, service } = await pageSession(ctx, a.tab, "read");
  if (a.pdf) return pdfShot(service, rec, session, now);
  return pngShot(session, a);
}
