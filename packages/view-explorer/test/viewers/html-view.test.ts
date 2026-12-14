import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext } from "../../src/viewers/frame";

useDom();

let view: typeof import("../../src/viewers/html-view");
beforeAll(async () => {
  view = await import("../../src/viewers/html-view");
});

afterEach(() => document.body.replaceChildren());

async function setup(extra: { dirty?: boolean; fail?: boolean } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const call = async () => {
    if (extra.fail) throw new Error("no");
    return { url: "about:blank" };
  };
  const ctx = { host, text: "<p>draft</p>", name: "a.html", dirty: extra.dirty, state: { deps: { call } }, ref: { project: "p", path: "a.html" }, signal: new AbortController().signal };
  await view.htmlViewer(ctx as unknown as ViewerContext);
  return host.querySelector("iframe")!;
}

describe("html viewer", () => {
  test("a ticket page runs scripts without the app's origin", async () => {
    const frame = await setup();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe("about:blank");
  });

  test("a draft or a missing ticket shows the text with scripts blocked", async () => {
    for (const extra of [{ dirty: true }, { fail: true }]) {
      const frame = await setup(extra);
      expect(frame.getAttribute("sandbox")).toBe("");
      expect(frame.srcdoc).toBe("<p>draft</p>");
      document.body.replaceChildren();
    }
  });
});
