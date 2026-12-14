import type { BrowserRoutes } from "@kedalion/contract/browser";
import type { ClientMsg, ServerMsg } from "@kedalion/contract/browser-protocol";
import { signal } from "../../../ui/src/core/signal";
import type { BrowserCall } from "../../src/api";
import { createCtx, type BrowserCtx } from "../../src/ctx";
import { createBrowserStore } from "../../src/state/store";
import type { BrowserStream, StreamState } from "../../src/state/stream";

export interface FakeStream extends BrowserStream {
  sent: ClientMsg[];
  disposed: boolean;
  push(msg: ServerMsg): void;
  pushFrame(jpeg: Uint8Array, seq: number): void;
  pushTicketError(e: unknown): void;
  setState(s: StreamState): void;
}

export function fakeStream(): FakeStream {
  const state = signal<StreamState>("open");
  const messageFns = new Set<(m: ServerMsg) => void>();
  const frameFns = new Set<(jpeg: Uint8Array, seq: number) => void>();
  const ticketFns = new Set<(e: unknown) => void>();
  const s: FakeStream = {
    state,
    sent: [],
    disposed: false,
    send: (msg) => void s.sent.push(msg),
    reconnect: () => {},
    onMessage(fn) {
      messageFns.add(fn);
      return () => void messageFns.delete(fn);
    },
    onFrame(fn) {
      frameFns.add(fn);
      return () => void frameFns.delete(fn);
    },
    onTicketError(fn) {
      ticketFns.add(fn);
      return () => void ticketFns.delete(fn);
    },
    dispose() {
      s.disposed = true;
    },
    push: (msg) => void [...messageFns].forEach((fn) => fn(msg)),
    pushFrame: (jpeg, seq) => void [...frameFns].forEach((fn) => fn(jpeg, seq)),
    pushTicketError: (e) => void [...ticketFns].forEach((fn) => fn(e)),
    setState: (v) => state.set(v),
  };
  return s;
}

type Replies = { [N in keyof BrowserRoutes]?: BrowserRoutes[N]["reply"] | ((input: BrowserRoutes[N]["input"]) => BrowserRoutes[N]["reply"] | Promise<BrowserRoutes[N]["reply"]>) };

export interface FakeCtxOverrides {
  /** Reply (or handler, may throw/reject) per route name; unlisted routes reply `{ok: true}` (`status`, `favorites.get`, `tabs.list` have defaults). */
  replies?: Replies;
  popout?: boolean;
  stream?: FakeStream;
}

export interface FakeCtx {
  ctx: BrowserCtx;
  stream: FakeStream;
  calls: { name: string; input: unknown }[];
  notices: string[];
  errors: (string | undefined)[];
  push(msg: ServerMsg): void;
  pushFrame(jpeg: Uint8Array, seq: number): void;
}

export function fakeCtx(overrides: FakeCtxOverrides = {}): FakeCtx {
  const stream = overrides.stream ?? fakeStream();
  const calls: { name: string; input: unknown }[] = [];
  const notices: string[] = [];
  const errors: (string | undefined)[] = [];
  const defaults: Replies = {
    status: { state: "running", capabilities: { channel: "chrome", devtoolsFrontend: true, trace: true } },
    "favorites.get": { favorites: [] },
    "tabs.list": { tabs: [], active: null },
  };
  const replies: Replies = { ...defaults, ...overrides.replies };
  const call: BrowserCall = async (name, input) => {
    calls.push({ name, input });
    const r = replies[name] as unknown;
    if (typeof r === "function") return (await (r as (i: unknown) => unknown)(input)) as never;
    return (r === undefined ? { ok: true } : r) as never;
  };
  const store = createBrowserStore(stream, call);
  const ctx = createCtx({
    call,
    stream,
    store,
    popout: overrides.popout ?? false,
    notify: { notice: (t) => void notices.push(t), errorBar: (_k, t) => void errors.push(t) },
  });
  return { ctx, stream, calls, notices, errors, push: stream.push, pushFrame: stream.pushFrame };
}

export const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
