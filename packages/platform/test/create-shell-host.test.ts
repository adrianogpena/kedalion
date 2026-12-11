import { describe, expect, test } from "bun:test";
import { createShellHost } from "../src/create-shell-host";
import type { StartedEndOfSession } from "../src/end-of-session";
import { createFakeShellHost } from "../src/shell-host-fake";
import type { OpenWindowOptions, WindowHandle } from "../src/shell-host";

const opts: OpenWindowOptions = { id: "main", url: "http://127.0.0.1:1/", title: "Kedalion", guardClose: true };

function stubHandle(id: string): WindowHandle {
  return {
    id,
    focus() {},
    show() {},
    close() {},
    setTitle() {},
    setZoom() {},
    placement: () => ({ x: 0, y: 0, w: 1, h: 1, maximized: false }),
    onClose() {},
    onCloseRequest() {},
    onCrash() {},
  };
}

describe("createShellHost", () => {
  test("windows platform opens through the native layer and hands it the dispatcher when routed through windows", () => {
    const seen: Array<{ opts: OpenWindowOptions; viaDispatcher: boolean }> = [];
    const dispatcher = { query: async () => true, end: async () => {} };
    const started: StartedEndOfSession = { dispatcher, source: "window", viaWindows: true, stop() {} };
    const host = createShellHost({
      platform: "win32",
      openNativeWindow: (o, d) => (seen.push({ opts: o, viaDispatcher: d.endOfSession === dispatcher }), stubHandle(o.id)),
      startEndOfSession: () => started,
    });
    expect(host.supportsNativeWindow).toBe(true);
    host.openWindow(opts);
    host.onEndOfSession({ query: async () => {}, end: () => {} });
    host.openWindow({ ...opts, id: "b" });
    expect(seen.map((s) => s.viaDispatcher)).toEqual([false, true]);
    expect(seen[0]?.opts.guardClose).toBe(true);
  });

  test("macOS opens through the mac layer", () => {
    const ids: string[] = [];
    const host = createShellHost({ platform: "darwin", openMacWindow: (o) => (ids.push(o.id), stubHandle(o.id)) });
    expect(host.supportsNativeWindow).toBe(true);
    host.openWindow(opts);
    expect(ids).toEqual(["main"]);
  });

  test("another platform has no native window", () => {
    const host = createShellHost({ platform: "linux" });
    expect(host.supportsNativeWindow).toBe(false);
    expect(() => host.openWindow(opts)).toThrow();
  });

  test("showError goes to the given function", () => {
    const shown: string[] = [];
    createShellHost({ platform: "linux", showError: (t, m) => void shown.push(`${t}|${m}`) }).showError("T", "M");
    expect(shown).toEqual(["T|M"]);
  });
});

describe("createFakeShellHost", () => {
  test("a guarded window stays on a user close; handle.close() closes it", () => {
    const host = createFakeShellHost();
    const h = host.openWindow(opts);
    let requests = 0;
    let closed = 0;
    h.onCloseRequest(() => requests++);
    h.onClose(() => closed++);
    const w = host.windows[0]!;
    w.requestClose();
    expect(requests).toBe(1);
    expect(w.closed).toBe(false);
    h.close();
    expect(w.closed).toBe(true);
    expect(closed).toBe(1);
  });

  test("an unguarded window closes on a user close; crash, errors and end-of-session are recorded", async () => {
    const host = createFakeShellHost();
    const h = host.openWindow({ ...opts, guardClose: false });
    let crashed = 0;
    h.onCrash(() => crashed++);
    host.windows[0]!.crash();
    expect(crashed).toBe(1);
    host.windows[0]!.requestClose();
    expect(host.windows[0]!.closed).toBe(true);
    host.showError("A", "b");
    expect(host.errors).toEqual([{ title: "A", message: "b" }]);
    const seen: string[] = [];
    host.onEndOfSession({ query: () => Promise.reject(new Error("no")), end: (c) => void seen.push(`end ${c}`) });
    await expect(host.endSession.query()).rejects.toThrow("no");
    await host.endSession.end(true);
    expect(seen).toEqual(["end true"]);
  });
});
