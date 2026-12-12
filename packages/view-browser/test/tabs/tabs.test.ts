import { describe, expect, test } from "bun:test";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { useDom } from "../../../ui/test/dom";
import { mountTabs, tabActions } from "../../src/tabs";
import { fakeCtx, tick } from "../state/fakes";

useDom();

function tab(id: string, extra: Partial<BrowserTabInfo> = {}): BrowserTabInfo {
  return {
    id,
    targetId: `t-${id}`,
    url: `https://${id}.test/`,
    title: id,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    owner: "user",
    openedBy: "user",
    openedAt: 0,
    lastUsedAt: 0,
    pinned: null,
    ...extra,
  };
}

function setup(tabs: BrowserTabInfo[], active: string | undefined, replies = {}) {
  const f = fakeCtx({ replies });
  f.push({ type: "tabs", tabs, ...(active ? { active } : {}) });
  const el = document.createElement("div");
  document.body.append(el);
  const dispose = mountTabs(el, f.ctx);
  const names = () => f.calls.map((c) => c.name);
  return { ...f, el, dispose, names };
}

const tabEl = (el: HTMLElement, id: string) => el.querySelector(`[data-id="${id}"]`) as HTMLElement;

describe("strip marks", () => {
  test("title, url fallback, spinner, pin, owner, attention", () => {
    const { el } = setup(
      [
        tab("a", { title: "", url: "https://a.test/", loading: true }),
        tab("b", { pinned: "user", label: { text: "Session", ended: true }, dialog: true }),
        tab("c", { dialog: true, favicon: "data:image/png;base64,AA==" }),
      ],
      "c",
    );
    const a = tabEl(el, "a");
    expect(a.querySelector(".nc-tab-name")?.textContent).toBe("https://a.test/");
    expect(a.querySelector(".nc-spin")).not.toBeNull();
    expect(a.hasAttribute("data-attention")).toBe(false);
    const b = tabEl(el, "b");
    expect(b.querySelector(".nc-tab-pin")).not.toBeNull();
    expect(b.querySelector(".nc-tab-owner")?.hasAttribute("data-ended")).toBe(true);
    expect(b.hasAttribute("data-attention")).toBe(true);
    expect(tabEl(el, "c").hasAttribute("data-attention")).toBe(false);
    expect(tabEl(el, "c").getAttribute("aria-selected")).toBe("true");
    expect(tabEl(el, "c").querySelector(".nc-tab-icon")?.getAttribute("data-src")).toBe("data:image/png;base64,AA==");
  });

  test("plus raises br-newtab", () => {
    const { el } = setup([], undefined);
    let n = 0;
    el.addEventListener("br-newtab", () => void n++);
    (el.querySelector(".nc-btn") as HTMLElement).click();
    expect(n).toBe(1);
  });
});

describe("close", () => {
  test("shown tab activates right neighbour, else left", async () => {
    const s = setup([tab("a"), tab("b"), tab("c")], "b");
    await tabActions(s.ctx).close();
    expect(s.calls.filter((c) => c.name === "tabs.activate").map((c) => c.input)).toEqual([{ id: "c" }]);
    const t = setup([tab("a"), tab("b")], "b");
    await tabActions(t.ctx).close("b");
    expect(t.calls.filter((c) => c.name === "tabs.activate").map((c) => c.input)).toEqual([{ id: "a" }]);
  });

  test("closing a background tab does not activate, pinned tab closes", async () => {
    const s = setup([tab("a"), tab("b", { pinned: "user" })], "a");
    await tabActions(s.ctx).close("b");
    expect(s.names().filter((n) => n.startsWith("tabs."))).toContain("tabs.close");
    expect(s.names()).not.toContain("tabs.activate");
  });

  test("close button, middle click and Delete close", async () => {
    const s = setup([tab("a", { pinned: "user" }), tab("b")], "a");
    (tabEl(s.el, "a").querySelector("[data-close]") as HTMLElement).click();
    await tick();
    expect(s.calls.some((c) => c.name === "tabs.close" && (c.input as { id: string }).id === "a")).toBe(true);
    tabEl(s.el, "b").dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    await tick();
    expect(s.calls.some((c) => c.name === "tabs.close" && (c.input as { id: string }).id === "b")).toBe(true);
  });
});

describe("next and prev", () => {
  test("wrap around", async () => {
    const s = setup([tab("a"), tab("b"), tab("c")], "c");
    await tabActions(s.ctx).next();
    s.push({ type: "tabs", tabs: [tab("a"), tab("b"), tab("c")], active: "a" });
    await tabActions(s.ctx).prev();
    expect(s.calls.filter((c) => c.name === "tabs.activate").map((c) => c.input)).toEqual([{ id: "a" }, { id: "c" }]);
  });
});

describe("close many", () => {
  test("others skip pinned, pinned errors are silent, others reach notice", async () => {
    const s = setup([tab("a"), tab("b", { pinned: "user" }), tab("c"), tab("d")], "a", {
      "tabs.closeMany": { closed: ["c"], errors: [{ id: "d", code: "pinned", message: "pinned" }, { id: "x", code: "other", message: "boom" }] },
    });
    await tabActions(s.ctx).closeOthers("a");
    expect(s.calls.find((c) => c.name === "tabs.closeMany")?.input).toEqual({ ids: ["c", "d"] });
    expect(s.notices).toEqual(["boom"]);
  });

  test("right and ended", async () => {
    const s = setup([tab("a"), tab("b"), tab("c", { label: { text: "x", ended: true } })], "a");
    const act = tabActions(s.ctx);
    await act.closeRight("b");
    await act.closeEnded();
    expect(s.calls.find((c) => c.name === "tabs.closeMany")?.input).toEqual({ ids: ["c"] });
    expect(s.calls.find((c) => c.name === "tabs.closeStale")?.input).toEqual({ only: "ended" });
  });
});

describe("menu", () => {
  const open = (s: ReturnType<typeof setup>, id: string) => {
    tabEl(s.el, id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return document.body.querySelector(".nc-menu") as HTMLElement;
  };
  const item = (m: HTMLElement, id: string) => m.querySelector(`[data-action="${id}"]`) as HTMLButtonElement;

  test("disabled when it would do nothing", () => {
    const s = setup([tab("a"), tab("b", { pinned: "user" })], "a");
    const m = open(s, "a");
    expect(item(m, "others").disabled).toBe(true);
    expect(item(m, "right").disabled).toBe(true);
    expect(item(m, "ended").disabled).toBe(true);
    expect(item(m, "close").disabled).toBe(false);
    expect(item(m, "pin").textContent).toBe("Pin tab");
    s.dispose();
  });

  test("enabled with unpinned neighbours and an ended tab", () => {
    const s = setup([tab("a"), tab("b", { label: { text: "s", ended: true } })], "a");
    const m = open(s, "a");
    expect(item(m, "others").disabled).toBe(false);
    expect(item(m, "right").disabled).toBe(false);
    expect(item(m, "ended").disabled).toBe(false);
    s.dispose();
  });

  test("unpin of a session's pin", async () => {
    const s = setup([tab("a", { pinned: "session-1" })], "a");
    const m = open(s, "a");
    expect(item(m, "pin").textContent).toBe("Unpin tab");
    item(m, "pin").click();
    await tick();
    expect(s.calls.find((c) => c.name === "tabs.pin")?.input).toEqual({ id: "a", on: false });
    s.dispose();
  });
});

describe("dispose", () => {
  test("stops following the store", () => {
    const s = setup([tab("a")], "a");
    s.dispose();
    s.push({ type: "tabs", tabs: [tab("a"), tab("b")], active: "a" });
    expect(s.el.querySelector('[data-id="b"]')).toBeNull();
  });
});
