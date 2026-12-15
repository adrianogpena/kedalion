import { RpcError } from "../../ui/src/core/rpc";
import { notify as realNotify, type Notify } from "../../ui/src/core/services";
import { call as realCall, type BrowserCall } from "./api";
import { browserStateStrings as stateStrings } from "@kedalion/strings";
import { createBrowserStore, type BrowserStore } from "./state/store";
import { createStream, type BrowserStream } from "./state/stream";

export interface BrowserCtx {
  store: BrowserStore;
  stream: BrowserStream;
  call: BrowserCall;
  /** Sends the raw text to `tabs.navigate` of the active tab, or `tabs.open` when there is none or `newTab`. Never rejects. */
  openText(text: string, opts?: { newTab?: boolean }): Promise<void>;
  notice(text: string): void;
  error(text: string | undefined): void;
  popout: boolean;
  /** Disposes the store and stream this ctx created. */
  dispose(): void;
}

export interface ViewportHandle {
  root: HTMLElement;
  frame: HTMLElement;
  page: HTMLElement;
  focus(): void;
  chord(key: "a" | "c" | "x"): void;
  paste(): Promise<void>;
  /** Maps page CSS pixels to client coordinates. */
  toLocal(x: number, y: number): { x: number; y: number };
  dispose(): void;
}

export interface CtxDeps {
  call?: BrowserCall;
  stream?: BrowserStream;
  store?: BrowserStore;
  notify?: Pick<Notify, "notice" | "errorBar">;
  popout?: boolean;
}

const ERROR_KEY = "browser";

function inPopout(): boolean {
  return /^#\/popout\//.test(globalThis.location?.hash ?? "");
}

export function createCtx(deps: CtxDeps = {}): BrowserCtx {
  const call = deps.call ?? realCall;
  const notify = deps.notify ?? realNotify;
  const ownStream = deps.stream === undefined;
  const stream = deps.stream ?? createStream({ call });
  const ownStore = deps.store === undefined;
  const store = deps.store ?? createBrowserStore(stream, call);
  let errorShown = false;

  const ctx: BrowserCtx = {
    store,
    stream,
    call,
    popout: deps.popout ?? inPopout(),
    notice: (text) => notify.notice(text),
    error(text) {
      if (text === undefined && !errorShown) return;
      errorShown = text !== undefined;
      notify.errorBar(ERROR_KEY, text);
    },
    async openText(text, opts) {
      const active = store.activeId.get();
      try {
        if (active !== undefined && !opts?.newTab) await call("tabs.navigate", { id: active, url: text });
        else await call("tabs.open", { url: text, activate: true });
        ctx.error(undefined);
      } catch (e) {
        if (e instanceof RpcError && (e.kind === "invalid" || e.kind === "forbidden" || e.kind === "notfound")) ctx.notice(e.message || stateStrings.openFailed);
        else ctx.error(e instanceof Error && e.message ? e.message : stateStrings.openFailed);
      }
    },
    dispose() {
      if (ownStore) store.dispose();
      if (ownStream) stream.dispose();
    },
  };
  return ctx;
}
