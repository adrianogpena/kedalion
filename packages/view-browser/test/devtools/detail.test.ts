import { afterEach, describe, expect, test } from "bun:test";
import type { BrowserNetworkEntry, NetworkDetail } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { copyAsCurl, mountNetworkDetail } from "../../src/devtools/panes/detail";
import type { DevtoolsCtx } from "../../src/devtools/types";
import { fakeCtx, tick, type FakeCtxOverrides } from "../state/fakes";

useDom();

const disposers: (() => void)[] = [];
const copied: string[] = [];

afterEach(() => {
  for (const d of disposers.splice(0)) d();
  copied.length = 0;
  document.body.replaceChildren();
});

const entry = (id: number, extra: Partial<BrowserNetworkEntry> = {}): BrowserNetworkEntry => ({
  id,
  requestId: `r${id}`,
  method: "POST",
  url: `http://x.test/api/${id}`,
  status: 200,
  mime: "text/plain",
  size: 2048,
  timing: 12.6,
  done: true,
  ...extra,
});

const detail = (extra: Partial<NetworkDetail> = {}): NetworkDetail => ({
  requestHeaders: { "Content-Type": "application/json", accept: "*/*" },
  responseHeaders: { "content-type": "text/plain" },
  postData: '{"a":1}',
  body: "hello needle",
  ...extra,
});

function mount(reply: (input: { tab: string; id: number }) => { detail: NetworkDetail | null } | Promise<{ detail: NetworkDetail | null }>, overrides: FakeCtxOverrides = {}) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
  const f = fakeCtx({ ...overrides, replies: { "network.detail": reply } });
  f.push({ type: "tabs", tabs: [{ id: "a", url: "http://x.test/", title: "a" } as BrowserTabInfo], active: "a" });
  const dt = { browser: f.ctx } as DevtoolsCtx;
  const current = signal<BrowserNetworkEntry | undefined>(undefined);
  const bodySearch = signal("");
  let closed = 0;
  const el = document.createElement("div");
  document.body.append(el);
  disposers.push(mountNetworkDetail(el, dt, { entry: current, bodySearch, onClose: () => void closed++ }));
  const q = <E extends HTMLElement = HTMLElement>(sel: string): E => el.querySelector<E>(sel)!;
  const show = async (e: BrowserNetworkEntry | undefined) => {
    current.set(e);
    await tick();
  };
  const open = (name: "headers" | "request" | "response" | "timing") => q(`[data-st="${name}"]`).click();
  const panel = () => q('[role="tabpanel"]').textContent ?? "";
  const type = (text: string) => {
    const input = q<HTMLInputElement>("[data-find]");
    input.value = text;
    input.dispatchEvent(new Event("input"));
  };
  return { ...f, dt, el, q, current, bodySearch, show, open, panel, type, closed: () => closed };
}

describe("network detail", () => {
  test("hidden until a request is selected; headers", async () => {
    const m = mount(() => ({ detail: detail({ blockedCookies: ["sid: SameSite"] }) }));
    expect(m.el.hidden).toBe(true);
    await m.show(entry(1));
    expect(m.el.hidden).toBe(false);
    expect(m.calls.at(-1)).toEqual({ name: "network.detail", input: { tab: "a", id: 1 } });
    const text = m.panel();
    for (const part of ["General", "http://x.test/api/1", "200", "Response headers", "Request headers", "accept", "Blocked cookies", "sid: SameSite"]) expect(text).toContain(part);
    await m.show(undefined);
    expect(m.el.hidden).toBe(true);
  });

  test("tabs select by click and arrow keys; close", async () => {
    const m = mount(() => ({ detail: detail() }));
    await m.show(entry(1));
    expect(m.q('[role="tablist"]')).toBeTruthy();
    const headers = m.q('[data-st="headers"]');
    headers.focus();
    headers.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(m.q('[data-st="request"]').getAttribute("aria-selected")).toBe("true");
    expect(m.q('[data-st="request"]').tabIndex).toBe(0);
    expect(headers.tabIndex).toBe(-1);
    expect(m.panel()).toContain("Copy decoded body");
    m.open("timing");
    expect(m.panel()).toContain("13 ms");
    expect(m.panel()).toContain("2.0 kB");
    m.q("[data-close]").click();
    expect(m.closed()).toBe(1);
  });

  test("request: decoded, raw, operations, markup stays text", async () => {
    const post = "_transaction=" + encodeURIComponent("<transaction><operation>fetchThing</operation><values><id>7</id></values></transaction>");
    const m = mount(() => ({ detail: detail({ requestHeaders: { "content-type": "application/x-www-form-urlencoded" }, postData: post }) }));
    await m.show(entry(1));
    m.open("request");
    expect(m.panel()).toContain("Operations (1)");
    expect(m.q("li strong").textContent).toBe("fetchThing");
    expect(m.q("pre").textContent).toContain("<operation>fetchThing</operation>");
    expect(m.el.querySelector("operation")).toBeNull();
    m.q("[data-raw]").click();
    expect(m.q("pre").textContent).toBe(post);
    expect(m.panel()).not.toContain("Operations (1)");
    m.q("[data-copy]").click();
    await tick();
    expect(copied[0]).toContain("fetchThing");
    expect(m.notices).toContain("Copied");
  });

  test("no payload and no body", async () => {
    const m = mount(() => ({ detail: { requestHeaders: {}, responseHeaders: {} } }));
    await m.show(entry(1));
    expect(m.panel()).toContain("None");
    m.open("request");
    expect(m.panel()).toContain("This request has no payload.");
    m.open("response");
    expect(m.panel()).toContain("No response body.");
  });

  test("response: paging and find", async () => {
    const lines = Array.from({ length: 3000 }, (_, i) => (i === 10 ? "a needle here" : `line number ${i}`)).join("\n");
    const m = mount(() => ({ detail: detail({ body: lines }) }));
    await m.show(entry(1));
    m.open("response");
    const count = Math.ceil(lines.length / 20000);
    expect(m.q("[data-slice]").textContent).toBe(`Slice 1 of ${count}`);
    expect(m.q("pre").textContent).toBe(lines.slice(0, 20000));
    expect(m.q<HTMLButtonElement>("[data-prev]").disabled).toBe(true);
    m.q("[data-next]").click();
    expect(m.q("pre").textContent).toBe(lines.slice(20000, 40000));
    m.type("needle");
    expect(m.panel()).toContain("1 matching lines");
    expect(m.q("pre").textContent).toBe("9: line number 8\n10: line number 9\n11: a needle here\n12: line number 11\n13: line number 12");
    expect(m.q("mark").textContent).toBe("needle");
    m.q("[data-copy]").click();
    await tick();
    expect(copied).toEqual([lines]);
  });

  test("base64 text is decoded; binary and images are not text", async () => {
    let body: NetworkDetail = detail({ base64: true, body: Buffer.from("olá <b>x</b>", "utf8").toString("base64") });
    const m = mount(() => ({ detail: body }));
    await m.show(entry(1, { mime: "application/json" }));
    m.open("response");
    expect(m.q("pre").textContent).toBe("olá <b>x</b>");
    expect(m.el.querySelector("b")).toBeNull();
    body = detail({ base64: true, body: "AAEC" });
    await m.show(entry(2, { mime: "application/octet-stream" }));
    expect(m.panel()).toContain("Binary response.");
    expect(m.el.querySelector("[data-copy]")).toBeNull();
    await m.show(entry(3, { mime: "image/png" }));
    expect(m.q<HTMLImageElement>("img").src).toBe("data:image/png;base64,AAEC");
  });

  test("truncated note and WebSocket frames", async () => {
    let body: NetworkDetail = detail({ truncated: true });
    const m = mount(() => ({ detail: body }));
    await m.show(entry(1));
    m.open("response");
    expect(m.panel()).toContain("The response was truncated.");
    body = { requestHeaders: {}, responseHeaders: {}, frames: [{ dir: "sent", opcode: 1, payload: "ping", ts: 1 }] };
    await m.show(entry(2));
    expect(m.panel()).toContain("WebSocket frames (1)");
    expect(m.panel()).toContain("Sent 1 ping");
    expect(m.panel()).not.toContain("No response body.");
  });

  test("unavailable and failed load", async () => {
    let fail = false;
    const m = mount(() => {
      if (fail) throw new RpcError(500, "internal" as RpcError["kind"], "x", "boom");
      return { detail: null };
    });
    await m.show(entry(1));
    expect(m.panel()).toContain("Details are no longer available.");
    expect(m.q<HTMLButtonElement>("[data-curl]").disabled).toBe(true);
    fail = true;
    await m.show(entry(2));
    expect(m.panel()).toContain("Details are no longer available.");
    expect(m.errors).toEqual(["boom"]);
  });

  test("loads again once when a pending request finishes", async () => {
    let done = false;
    const m = mount(() => ({ detail: detail(done ? { body: "final" } : { body: undefined as unknown as string }) }));
    await m.show(entry(1, { done: false }));
    m.open("response");
    expect(m.panel()).toContain("No response body.");
    await m.show(entry(1, { done: false, size: 5 }));
    expect(m.calls.filter((c) => c.name === "network.detail").length).toBe(1);
    done = true;
    await m.show(entry(1));
    await m.show(entry(1, { size: 9 }));
    expect(m.calls.filter((c) => c.name === "network.detail").length).toBe(2);
    expect(m.q("pre").textContent).toBe("final");
  });

  test("a late answer for another request is dropped", async () => {
    const replies = new Map<number, (r: { detail: NetworkDetail }) => void>();
    const m = mount((input) => new Promise((resolve) => replies.set(input.id, resolve)));
    await m.show(entry(1));
    expect(m.panel()).toContain("Loading…");
    await m.show(entry(2));
    m.open("response");
    replies.get(2)!({ detail: detail({ body: "second" }) });
    await tick();
    replies.get(1)!({ detail: detail({ body: "first" }) });
    await tick();
    expect(m.q("pre").textContent).toBe("second");
  });

  test("body search highlights at most 500 hits", async () => {
    const m = mount(() => ({ detail: detail({ body: "zz ".repeat(700), postData: "zz ".repeat(700), requestHeaders: {} }) }));
    await m.show(entry(1));
    m.open("response");
    expect(m.el.querySelectorAll("mark").length).toBe(0);
    m.bodySearch.set("ZZ");
    expect(m.el.querySelectorAll("mark").length).toBe(500);
    m.open("request");
    expect(m.el.querySelectorAll("mark").length).toBe(500);
  });

  test("copy as cURL from the button and from a row", async () => {
    const m = mount(() => ({ detail: detail({ requestHeaders: { accept: "*/*", host: "x.test" }, postData: "a=1" }) }));
    const curl = "curl 'http://x.test/api/1' -X POST -H 'accept: */*' --data-raw 'a=1'";
    await m.show(entry(1));
    m.q("[data-curl]").click();
    await tick();
    await copyAsCurl(m.dt, entry(1));
    expect(copied).toEqual([curl, curl]);
    expect(m.notices).toEqual(["Copied", "Copied"]);
  });

  test("copy as cURL never rejects", async () => {
    let fail = false;
    const m = mount(() => {
      if (fail) throw new RpcError(404, "notfound", "x", "No such tab.");
      return { detail: null };
    });
    await copyAsCurl(m.dt, entry(1));
    fail = true;
    await copyAsCurl(m.dt, entry(1));
    expect(m.notices).toEqual(["Details are no longer available.", "No such tab."]);
    expect(copied).toEqual([]);
  });
});
