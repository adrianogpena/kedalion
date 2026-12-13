import { z } from "zod";

/** Stream socket of the Browser view (one per window, one-time ticket from `browser.stream.ticket`). browser.md § UI RPC and sockets. */
export const BROWSER_STREAM_PATH = "/api/browser/stream";
/** DevTools relay socket (ticket from `browser.devtools.ticket`). */
export const BROWSER_DEVTOOLS_SOCKET_PATH = "/api/browser/devtools";
/** Prefix under which the DevTools frontend assets are served. */
export const BROWSER_DEVTOOLS_ASSET_PREFIX = "/api/browser/devtools/";
export const MAX_CLIENT_MESSAGE_BYTES = 64 * 1024;
/** A binary server message is `u32 big-endian sequence` + JPEG bytes. */
export const FRAME_HEADER_BYTES = 4;

const modifiers = z.object({
  alt: z.boolean().optional(),
  ctrl: z.boolean().optional(),
  meta: z.boolean().optional(),
  shift: z.boolean().optional(),
});
const num = z.number().finite();

export const uiInputEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mouse"),
    action: z.enum(["move", "down", "up"]),
    x: num,
    y: num,
    button: z.enum(["none", "left", "middle", "right"]).optional(),
    clickCount: num.optional(),
    modifiers: modifiers.optional(),
  }),
  z.object({ type: z.literal("wheel"), x: num, y: num, deltaX: num, deltaY: num, modifiers: modifiers.optional() }),
  z.object({
    type: z.literal("key"),
    action: z.enum(["down", "up"]),
    key: z.string().max(64),
    code: z.string().max(64).optional(),
    modifiers: modifiers.optional(),
    repeat: z.boolean().optional(),
  }),
  z.object({ type: z.literal("text"), text: z.string().max(16_384) }),
]);
export type UiInput = z.infer<typeof uiInputEventSchema>;

export const clientMsgSchema = z.discriminatedUnion("type", [
  /** The view is shown and the window focused. */
  z.object({ type: z.literal("visible"), visible: z.boolean() }),
  z.object({ type: z.literal("viewport"), w: num.positive(), h: num.positive(), dpr: num.positive() }),
  /** Which DevTools panes are open; console and network entries are pushed for the shown tab only while their pane is open. */
  z.object({ type: z.literal("panes"), console: z.boolean().optional(), network: z.boolean().optional() }),
  z.object({ type: z.literal("input"), event: uiInputEventSchema }),
  z.object({ type: z.literal("activate"), tab: z.string().min(1) }),
  z.object({ type: z.literal("selectChoice"), id: z.string(), value: z.string() }),
  z.object({ type: z.literal("dialogAnswer"), tab: z.string().min(1), accept: z.boolean(), text: z.string().optional() }),
]);
export type ClientMsg = z.infer<typeof clientMsgSchema>;

const tabSchema = z.object({
  id: z.string(),
  targetId: z.string(),
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  owner: z.string(),
  openedBy: z.enum(["mcp", "user", "link"]),
  openedAt: z.number(),
  lastUsedAt: z.number(),
  pinned: z.string().nullable(),
  /** A `data:` url. */
  favicon: z.string().optional(),
  /** Absent for `user` tabs. */
  label: z.object({ text: z.string(), ended: z.boolean() }).optional(),
  /** A page dialog waits. */
  dialog: z.boolean().optional(),
});
export type BrowserTabInfo = z.infer<typeof tabSchema>;

/** JSON server messages; a frame is a binary message (see FRAME_HEADER_BYTES). */
export const serverMsgSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tabs"), tabs: z.array(tabSchema), active: z.string().optional() }),
  /** Entries upsert by `entry.id`. */
  z.object({ type: z.literal("console"), tab: z.string(), entry: z.unknown() }),
  z.object({ type: z.literal("network"), tab: z.string(), entry: z.unknown() }),
  /** The log was emptied; also sent before every backlog. */
  z.object({ type: z.literal("logsCleared"), tab: z.string(), kind: z.enum(["console", "network"]) }),
  /** Preserve log of the tab (one flag for both logs). */
  z.object({ type: z.literal("preserve"), tab: z.string(), on: z.boolean() }),
  z.object({ type: z.literal("dialog"), tab: z.string(), kind: z.string(), message: z.string(), defaultPrompt: z.string().optional() }),
  z.object({ type: z.literal("fileChooser"), tab: z.string(), id: z.string(), multiple: z.boolean() }),
  z.object({ type: z.literal("select"), tab: z.string(), id: z.string(), options: z.array(z.unknown()) }),
  z.object({ type: z.literal("download"), tab: z.string().optional(), path: z.string(), state: z.enum(["done", "failed"]), error: z.string().optional() }),
  z.object({ type: z.literal("emulation"), tab: z.string(), emulation: z.record(z.string(), z.unknown()).nullable() }),
  z.object({ type: z.literal("clipboard"), text: z.string() }),
  z.object({ type: z.literal("contextmenu"), tab: z.string(), x: z.number(), y: z.number(), info: z.unknown() }),
  z.object({ type: z.literal("paused"), tab: z.string(), paused: z.boolean(), reason: z.string().optional() }),
  z.object({ type: z.literal("notice"), text: z.string() }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type ServerMsg = z.infer<typeof serverMsgSchema>;

function parseJson(raw: string, max: number): unknown {
  if (raw.length > max) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The message a view sent, or null when it is not valid JSON of a known, well-formed shape. */
export function parseClientMsg(raw: string): ClientMsg | null {
  const r = clientMsgSchema.safeParse(parseJson(raw, MAX_CLIENT_MESSAGE_BYTES));
  return r.success ? r.data : null;
}

export function parseServerMsg(raw: string): ServerMsg | null {
  const r = serverMsgSchema.safeParse(parseJson(raw, Number.MAX_SAFE_INTEGER));
  return r.success ? r.data : null;
}

export const encodeServerMsg = (msg: ServerMsg): string => JSON.stringify(msg);

export function decodeFrame(data: ArrayBuffer | Uint8Array): { seq: number; jpeg: Uint8Array } | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length <= FRAME_HEADER_BYTES) return null;
  const seq = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
  return { seq, jpeg: bytes.subarray(FRAME_HEADER_BYTES) };
}
