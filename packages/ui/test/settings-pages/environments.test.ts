import { afterEach, expect, test } from "bun:test";
import { mountEnvironments, type Environment, type EnvironmentCalls } from "../../src/settings-pages/environments";
import { mountProjectDefaults, type DefaultCalls, type ProjectDefault } from "../../src/settings-pages/project-defaults";
import { useDom } from "../dom";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const seed: Environment = {
  id: "e1",
  name: "Dev",
  hosts: ["localhost:8080"],
  vars: [
    { name: "baseUrl", value: "http://localhost:8080", secret: false, enabled: true },
    { name: "token", value: "", secret: true, enabled: true, set: true },
  ],
};

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
});

function mountHost() {
  const host = document.createElement("div");
  document.body.append(host);
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T;
  const click = async (sel: string) => {
    $(sel).click();
    await flush();
  };
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement>(sel);
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = async (sel: string) => {
    $(sel).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  };
  return { host, $, click, type, submit };
}

async function mount(list: Environment[] = [seed]) {
  const calls: [string, unknown][] = [];
  const fake: EnvironmentCalls = {
    list: async () => list,
    save: async (input) => void calls.push(["save", input]),
    remove: async (id) => void calls.push(["remove", id]),
    test: async (id) => {
      calls.push(["test", id]);
      return { ok: true, message: "OK." };
    },
  };
  const page = mountHost();
  stop = mountEnvironments(page.host, {
    calls: fake,
    notify: { notice: () => {}, errorBar: () => {} },
    ask: { confirm: async () => ({ ok: true }) },
  });
  await flush();
  return { ...page, calls };
}

const vars = (p: { calls: [string, unknown][] }) => (p.calls[0]![1] as { vars: unknown[] }).vars;

test("a stored secret shows Set, is not sent, and Replace sends only what was typed", async () => {
  const p = await mount();
  await p.click('[data-act="edit"]');
  expect(p.$(".nc-env-secret").textContent).toContain("Set");
  expect(p.host.querySelector('input[type="password"]')).toBeNull();
  await p.submit("#de-form");
  expect(vars(p)[1]).toEqual({ name: "token", secret: true, enabled: true });
  await p.click('[data-act="edit"]');
  await p.click("[data-replace]");
  p.type('input[type="password"]', "s3cret");
  p.calls.length = 0;
  await p.submit("#de-form");
  expect(vars(p)[1]).toEqual({ name: "token", secret: true, enabled: true, value: "s3cret" });
});

test("a renamed secret keeps its stored value", async () => {
  const p = await mount();
  await p.click('[data-act="edit"]');
  p.type('tr[data-i="1"] [data-f="name"]', "apiToken");
  await p.submit("#de-form");
  expect(vars(p)[1]).toEqual({ name: "apiToken", secret: true, enabled: true, from: "token" });
});

test("a new environment with no host omits hosts and drops blank rows; a saved one sends the empty list", async () => {
  const p = await mount();
  await p.click('[data-act="add"]');
  p.type("#de-name", "Test");
  await p.submit("#de-form");
  expect(p.calls[0]![1]).toEqual({ name: "Test", vars: [] });
  p.calls.length = 0;
  await p.click('[data-act="edit"]');
  p.type("#de-hosts", "");
  expect(p.$("#de-nohost").textContent).toBe("Secrets cannot be sent until a host is listed.");
  await p.submit("#de-form");
  expect((p.calls[0]![1] as { hosts: string[] }).hosts).toEqual([]);
});

test("Test works on the saved record and is disabled once the form changes", async () => {
  const p = await mount();
  await p.click('[data-act="edit"]');
  await p.click('[data-act="test"]');
  expect(p.$("#de-test").textContent).toBe("OK.");
  p.type("#de-name", "Other");
  expect(p.$<HTMLButtonElement>('[data-act="test"]').disabled).toBe(true);
  expect(p.$("#de-test").textContent).toBe("");
});

test("delete asks, then removes", async () => {
  const p = await mount();
  await p.click('[data-act="delete"]');
  expect(p.calls).toEqual([["remove", "e1"]]);
});

test("project defaults show chips and save cleared fields as null", async () => {
  const saved: unknown[] = [];
  const entry: ProjectDefault = {
    projectId: "p1",
    name: "app",
    path: "/x/app",
    connection: "c1",
    environment: "gone",
    kubeContext: "dev",
    kubeNamespace: "ns",
  };
  const fake: DefaultCalls = {
    list: async () => [entry],
    connections: async () => [{ id: "c1", name: "Dev DB" }],
    environments: async () => [],
    contexts: async () => ["dev"],
    save: async (input) => void saved.push(input),
  };
  const p = mountHost();
  stop = mountProjectDefaults(p.host, { calls: fake, notify: { notice: () => {}, errorBar: () => {} } });
  await flush();
  expect([...p.host.querySelectorAll(".nc-badge")].map((b) => b.textContent)).toEqual(["Dev DB", "dev / ns"]);
  await p.click('[data-act="edit"]');
  p.type('[data-k="kubeContext"]', "");
  await p.submit("#dd-form");
  expect(p.$("#dd-err").textContent).toBe("A namespace needs a context.");
  p.type('[data-k="kubeNamespace"]', "");
  await p.submit("#dd-form");
  expect(saved).toEqual([{ projectId: "p1", connection: "c1", environment: null, kubeContext: null, kubeNamespace: null }]);
});
