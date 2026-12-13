import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { afterEach, describe, expect, test } from "bun:test";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { mountFrontend } from "../../src/devtools/panes/frontend";
import type { DevtoolsCtx, LogBook } from "../../src/devtools/types";
import { fakeCtx, tick } from "../state/fakes";

useDom();

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
});

async function mount(reply?: (tab: string) => { ticket: string; url: string }) {
  let n = 0;
  const answer = reply ?? ((tab: string) => ({ ticket: "T", url: `/api/browser/devtools/devtools/inspector.html?ticket=${++n}&tab=${tab}` }));
  const fake = fakeCtx({ replies: { "devtools.ticket": (input) => answer(input.tab) } });
  // Detached, so happy-dom never loads the iframe and the test fires its events.
  const el = document.createElement("div");
  const visible = signal(false);
  const dt: DevtoolsCtx = { browser: fake.ctx, logs: {} as LogBook, frontend: signal(true), show: () => {} };
  disposers.push(mountFrontend(el, dt, visible, "elements"));
  const show = (active: string) => fake.push({ type: "tabs", tabs: [{ id: "a" }, { id: "b" }] as BrowserTabInfo[], active });
  show("a");
  await tick();
  const frame = () => el.querySelector("iframe");
  const load = () => frame()!.dispatchEvent(new Event("load"));
  const tickets = () => fake.calls.filter((c) => c.name === "devtools.ticket").map((c) => (c.input as { tab: string }).tab);
  return { ...fake, el, visible, show, frame, load, tickets };
}

describe("devtools frontend pane", () => {
  test("asks for a ticket when visible, shows Loading until the load", async () => {
    const m = await mount();
    expect(m.tickets()).toEqual([]);
    m.visible.set(true);
    expect(m.el.textContent).toBe("Loading...");
    await tick();
    expect(m.frame()!.getAttribute("src")).toBe("/api/browser/devtools/devtools/inspector.html?ticket=1&tab=a");
    expect(m.frame()!.hidden).toBe(true);
    m.load();
    expect(m.frame()!.hidden).toBe(false);
    expect(m.el.textContent).toBe("");

    m.visible.set(false);
    m.visible.set(true);
    expect(m.tickets()).toEqual(["a"]);
  });

  test("asks again on a tab change, and only once shown", async () => {
    const m = await mount();
    m.visible.set(true);
    await tick();
    m.show("b");
    await tick();
    expect(m.tickets()).toEqual(["a", "b"]);
    m.visible.set(false);
    m.show("a");
    expect(m.frame()).toBeNull();
    expect(m.tickets()).toEqual(["a", "b"]);
    m.visible.set(true);
    expect(m.tickets()).toEqual(["a", "b", "a"]);
  });

  test("shows a ticket or load failure with Retry", async () => {
    let fail = true;
    const m = await mount(() => {
      if (fail) throw new RpcError(404, "notfound","unknownTab", "Unknown tab.");
      return { ticket: "T", url: "/api/browser/devtools/devtools/inspector.html?ticket=2" };
    });
    m.visible.set(true);
    await tick();
    expect(m.el.textContent).toBe("Unknown tab.Retry");
    fail = false;
    m.el.querySelector("button")!.click();
    await tick();
    m.frame()!.dispatchEvent(new Event("error"));
    expect(m.el.textContent).toBe("The DevTools frontend could not be loaded.Retry");

    m.el.querySelector("button")!.click();
    await tick();
    Object.defineProperty(m.frame(), "contentDocument", { value: { contentType: "text/plain", body: { textContent: "Invalid or expired ticket." } } });
    m.load();
    expect(m.el.textContent).toBe("Invalid or expired ticket.Retry");
    expect(m.tickets()).toEqual(["a", "a", "a"]);
  });

  test("refuses an address outside the asset prefix", async () => {
    for (const url of ["https://evil.test/api/browser/devtools/x", "//evil.test/x", "/api/browser/devtools/../rpc"]) {
      const m = await mount(() => ({ ticket: "T", url }));
      m.visible.set(true);
      await tick();
      expect(m.frame()).toBeNull();
      expect(m.el.querySelector("button")).not.toBeNull();
    }
  });
});
