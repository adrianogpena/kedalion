import type { CdpSession } from "@kedalion/cdp";
import { fakeService, fakeSession, type FakeOpts } from "../tools-page/fake";

export const bodyOf = (expression: string): string => {
  const start = expression.lastIndexOf("const v = await (") + "const v = await (".length;
  const end = expression.lastIndexOf("); return v === undefined");
  return expression.slice(start, end);
};

export type KdHandler = (body: string) => unknown | undefined;

const DEFAULTS = (body: string): unknown => {
  if (body.startsWith("kd.texts")) return [];
  if (body.startsWith("kd.focusInfo")) return "";
  if (body.startsWith("kd.info")) return { tag: "button", desc: 'button "OK"', editable: false };
  if (body.startsWith("kd.probe")) return { ok: true, x: 10, y: 20 };
  if (body.startsWith("!!kd.byRef")) return true;
  if (body.startsWith("kd.refs")) return (JSON.parse(body.slice(body.indexOf("(") + 1, -1)) as number[]).map((i) => `e${i + 1}`);
  if (body === "location.origin") return "https://example.test";
  if (body === "location.href") return "https://example.test/";
  return null;
};

export function pagePair(handler: KdHandler = () => undefined, opts: FakeOpts = {}) {
  const bodies: string[] = [];
  const session = fakeSession((method, params) => {
    if (method !== "Runtime.evaluate") return {};
    const body = bodyOf(String(params.expression));
    bodies.push(body);
    const v = handler(body);
    const value = v === undefined ? DEFAULTS(body) : v;
    return { result: { type: "string", value: JSON.stringify(value) } };
  });
  const tabs = opts.tabs ?? [];
  const svc = fakeService({ ...opts, session: session as CdpSession, tabs });
  let dialog: { kind: string; message: string } | undefined;
  let clipboard = 0;
  Object.assign(svc.svc, {
    pendingDialog: () => dialog,
    scheduleClipboardSync: () => {
      clipboard++;
    },
  });
  return {
    ...svc,
    session,
    bodies,
    setDialog(d: { kind: string; message: string } | undefined) {
      dialog = d;
    },
    clipboard: () => clipboard,
    mouse: () => session.calls.filter((c) => c.method === "Input.dispatchMouseEvent").map((c) => `${c.params.type}:${c.params.x},${c.params.y}`),
  };
}
