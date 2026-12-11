import { describe, expect, test } from "bun:test";
import { createLinkRouter } from "../server/links";
import { createDesktopToasts } from "../server/toasts";

function setup(popped: string[] = []) {
  const calls: string[] = [];
  const published: unknown[] = [];
  const opened: string[] = [];
  const router = createLinkRouter({
    windows: {
      list: () => popped.map((v) => ({ id: v, view: v })),
      popOut: async (v) => (calls.push(`focus ${v}`), { id: v }),
      focusMain: () => void calls.push("main"),
    },
    publish: (_t, d) => void published.push(d),
    openExternal: (u) => void opened.push(u),
  });
  return { router, calls, published, opened };
}

describe("links", () => {
  test("undefined and focus bring the main window forward", async () => {
    const t = setup();
    await t.router(undefined);
    await t.router({ verb: "focus" });
    expect(t.calls).toEqual(["main", "main"]);
  });

  test("view and explorer verbs publish on the main window or focus the pop-out", async () => {
    const t = setup(["explorer"]);
    await t.router({ verb: "view", id: "agents" });
    await t.router({ verb: "explorer", path: "/a/b" });
    expect(t.calls).toEqual(["main", "focus explorer"]);
    expect(t.published).toEqual([
      { window: "main", verb: "view", value: "agents" },
      { window: "explorer", verb: "explorer", value: "/a/b" },
    ]);
  });

  test("session goes to agents, internal browser to browser, external opens the OS browser", async () => {
    const t = setup(["browser"]);
    await t.router({ verb: "session", id: "s1" });
    await t.router({ verb: "browser", url: "https://example.org/", external: false });
    await t.router({ verb: "browser", url: "https://example.org/x", external: true });
    await t.router({ verb: "browser", url: "file:///etc/hosts", external: false });
    expect(t.published).toEqual([
      { window: "main", verb: "session", value: "s1" },
      { window: "browser", verb: "browser", value: "https://example.org/" },
    ]);
    expect(t.opened).toEqual(["https://example.org/x"]);
  });
});

describe("toasts", () => {
  test("passes the toast to the platform notifier without muting and drops an over-long url", () => {
    const seen: Array<{ view: string; url?: string; force?: boolean }> = [];
    const toasts = createDesktopToasts({
      notify: (view, input) => (seen.push({ view, ...(input.url === undefined ? {} : { url: input.url }), force: input.force }), undefined as never),
      close: async () => null,
    });
    toasts.notify("agents", { body: "b", url: "https://e.org/" });
    toasts.notify("agents", { body: "b", url: `https://e.org/${"a".repeat(2100)}` });
    expect(seen).toEqual([
      { view: "agents", url: "https://e.org/", force: true },
      { view: "agents", force: true },
    ]);
  });
});
