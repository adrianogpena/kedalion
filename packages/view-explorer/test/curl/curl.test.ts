import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createEditor, type Editor } from "../../../editor/src/editor";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { CurlClient, CurlResponse } from "../../src/curl/client";
import { variableInfo, variableOptions } from "../../src/curl/variables";
import type { TextContext, TextFeatureHandle } from "../../src/text/seams";
import type { ExplorerState } from "../../src/types";

useDom();

const FIXTURE = readFileSync(join(import.meta.dir, "fixture.curl"), "utf8").replace(/\r\n/g, "\n");

let createCurlFeature: typeof import("../../src/curl/feature").createCurlFeature;
beforeAll(async () => {
  ({ createCurlFeature } = await import("../../src/curl/feature"));
});

let handle: TextFeatureHandle | undefined;
let editor: Editor | undefined;
afterEach(() => {
  handle?.destroy();
  editor?.destroy();
  handle = editor = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const reply = (id: string, status: number, text: string): CurlResponse => ({
  id,
  status,
  statusText: "",
  url: "https://api.test/users",
  redirected: false,
  ms: 5,
  totalMs: 8,
  size: text.length,
  truncated: false,
  contentType: "text/plain",
  headers: [["content-type", "text/plain"]],
  fileName: "users.txt",
  text,
});

async function setup() {
  const sent: string[] = [];
  const replies = [reply("1", 200, "one"), reply("2", 500, "two")];
  const client: CurlClient = {
    environments: async () => [{ id: "e1", name: "dev", vars: [{ name: "baseUrl", value: "https://api.test" }] }],
    async send(input) {
      sent.push(`${input.request.method} ${input.request.url}`);
      return replies[sent.length - 1] ?? replies[1]!;
    },
    save: async () => undefined,
  };
  const state = {
    deps: {
      setting: () => undefined,
      notify: { notice() {}, errorBar() {} },
      ask: { confirm: async () => ({ ok: false }), file: async () => undefined },
      onTopic: () => () => {},
      now: () => 0,
    },
  } as unknown as ExplorerState;
  const buffer = { text: signal(FIXTURE), revision: signal(0), meta: signal(undefined) };
  const feature = createCurlFeature(state, { client, setSetting: () => {} });
  const host = document.createElement("div");
  const bottomEl = document.createElement("div");
  document.body.append(host, bottomEl);
  editor = createEditor(host, { value: FIXTURE, language: "curl", context: { tabId: "t1", buffer } });
  handle = feature.mount({
    tabId: "t1",
    buffer,
    editor,
    bottom: { el: bottomEl, open: () => {} },
    refresh: () => {},
  } as unknown as TextContext);
  document.body.append(handle.controls!);
  await settle();
  return { sent };
}

const action = (id: string) => handle!.actions!().find((a) => a.id === id)!;

describe("curl panel", () => {
  test("lists the requests of the file", async () => {
    await setup();
    const names = [...document.querySelectorAll(".ex-curl-row .ex-curl-name")].map((e) => e.textContent);
    expect(names).toEqual(["users", "List users", "Add user"]);
  });

  test("runs the command at the cursor, pins it and diffs the next one", async () => {
    const { sent } = await setup();
    action("curl.run").run();
    await settle();
    expect(sent).toEqual(["GET https://api.test/users"]);
    expect($("[data-status]").textContent).toContain("200");
    expect($<HTMLButtonElement>('[data-act="diff"]').disabled).toBe(true);
    $('[data-act="pin"]').click();
    action("curl.run").run();
    await settle();
    $('[data-act="diff"]').click();
    const diff = $(".ex-curl-diff").textContent!;
    expect(diff).toContain("200 -> 500");
    expect(diff).toContain("two");
  });

  test("runs every command in order", async () => {
    const { sent } = await setup();
    action("curl.runAll").run();
    await settle();
    await settle();
    expect(sent).toEqual(["GET https://api.test/users", "POST {{baseUrl}}/users"]);
  });
});

describe("variables", () => {
  const vars = [
    { name: "token", secret: true, set: true },
    { name: "host", value: "x" },
    { name: "off", value: "y", enabled: false },
  ];
  test("defined, secret and undefined", () => {
    expect(variableInfo("host", vars).title).toBe("host = x");
    expect(variableInfo("token", vars).title).not.toContain("undefined");
    expect(variableInfo("off", vars).defined).toBe(false);
    expect(variableInfo("$uuid", vars).defined).toBe(true);
  });
  test("completion puts prefix matches first", () => {
    expect(variableOptions("t", vars).map((o) => o.label)).toEqual(["token", "host", "$timestamp", "$isoTimestamp", "$randomInt"]);
  });
});
