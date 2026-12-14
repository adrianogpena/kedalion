import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext } from "../../src/viewers/frame";

useDom();

let harViewer: typeof import("../../src/viewers/har-view").harViewer;
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-har" as string);
  ({ harViewer } = await import("../../src/viewers/har-view"));
});

afterEach(() => document.body.replaceChildren());

const entry = (method: string, url: string, status: number) => ({
  time: 12.4,
  request: { method, url, headers: [{ name: "Accept", value: "text/html" }] },
  response: { status, content: { size: 2048, mimeType: "text/html; charset=utf-8", text: `<p>${url}</p>` } },
});
const FIXTURE = JSON.stringify({ log: { entries: [entry("GET", "https://a.test/one", 200), entry("DELETE", "https://a.test/two", 404)] } });

async function setup(text = FIXTURE) {
  const host = document.createElement("div");
  document.body.append(host);
  const state = { buffers: { of: () => undefined } };
  await harViewer({ host, text, tabId: "t", state } as unknown as ViewerContext);
  const rows = () => [...host.querySelectorAll<HTMLElement>("tbody tr")];
  const detail = () => host.querySelector<HTMLElement>(".ex-har-detail")!;
  return { host, rows, detail };
}

describe("har viewer", () => {
  test("draws the requests with their classes and the summary", async () => {
    const { host, rows } = await setup();
    expect(rows()).toHaveLength(2);
    expect(rows()[1]!.children[0]!.getAttribute("data-method")).toBe("delete");
    expect(rows()[1]!.children[2]!.getAttribute("data-status")).toBe("4xx");
    expect(host.querySelector(".ex-table-sum")!.textContent).toContain("2 requests · 4.0 KB");
  });

  test("a row click opens its details and Close hides them", async () => {
    const { rows, detail } = await setup();
    expect(detail().hidden).toBe(true);
    rows()[1]!.click();
    expect(detail().hidden).toBe(false);
    expect(detail().textContent).toContain("<p>https://a.test/two</p>");
    expect(rows()[1]!.getAttribute("aria-selected")).toBe("true");
    detail().querySelector<HTMLElement>("button[data-act=close]")!.click();
    expect(detail().hidden).toBe(true);
    expect(rows()[1]!.getAttribute("aria-selected")).toBe("false");
  });

  test("a file without entries or with bad JSON shows a banner", async () => {
    expect((await setup("{}")).host.textContent).toContain("no log.entries");
    document.body.replaceChildren();
    expect((await setup("{")).host.textContent).toContain("Not a HAR file");
  });
});
