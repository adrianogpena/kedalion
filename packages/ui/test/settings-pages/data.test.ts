import { afterEach, expect, test } from "bun:test";
import { draftGuards } from "../../src/core/registry";
import { RpcError } from "../../src/core/rpc";
import { mountConnections, type Connection, type ConnectionCalls } from "../../src/settings-pages/connections";
import { useDom } from "../dom";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const seed: Connection = { id: "c1", name: "Dev", url: "host:1521/XE", user: "app", readOnlyAccount: true, password: { set: true } };

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
});

async function mount(opts: { list?: Connection[]; confirm?: boolean; fail?: RpcError } = {}) {
  const calls: [string, unknown][] = [];
  const notices: string[] = [];
  const bars: (string | undefined)[] = [];
  let list = opts.list ?? [seed];
  const run = async <T>(name: string, input: unknown, result: T): Promise<T> => {
    calls.push([name, input]);
    if (opts.fail) throw opts.fail;
    return result;
  };
  const fake: ConnectionCalls = {
    list: async () => list,
    save: (input) => run("save", input, {}),
    remove: async (id) => {
      await run("remove", id, {});
      list = list.filter((c) => c.id !== id);
    },
    setDefault: async (id) => {
      await run("default", id, {});
      list = list.map((c) => ({ ...c, isDefault: c.id === id }));
    },
    test: (input) => run("test", input, { ok: false as const, code: "dbLogin", message: "Login failed: wrong user or password." }),
  };
  const host = document.createElement("div");
  document.body.append(host);
  stop = mountConnections(host, {
    calls: fake,
    notify: { notice: (t) => void notices.push(t), errorBar: (_k, t) => void bars.push(t) },
    ask: { confirm: async () => ({ ok: opts.confirm ?? true }) },
  });
  await flush();
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T;
  const click = async (act: string) => {
    $(`[data-act="${act}"]`).click();
    await flush();
  };
  const type = (key: string, value: string) => {
    const el = $<HTMLInputElement>(`[data-f="${key}"]`);
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = async () => {
    $("#dc-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  };
  return { host, $, click, type, submit, calls, notices, bars };
}

test("lists a connection with its read-only chip and no password", async () => {
  const p = await mount();
  expect(p.host.textContent).toContain("app @ host:1521/XE");
  expect(p.host.textContent).toContain("read-only");
});

test("sets and clears the default connection", async () => {
  const p = await mount();
  await p.click("default");
  expect(p.calls).toEqual([["default", "c1"]]);
  expect(p.host.textContent).toContain("Clear default");
  await p.click("default");
  expect(p.calls[1]).toEqual(["default", null]);
  expect(p.host.textContent).toContain("Set as default");
});

test("shows the empty state", async () => {
  const p = await mount({ list: [] });
  expect(p.$(".nc-empty h3").textContent).toBe("No connections");
});

test("an untouched password is not sent, a typed one is", async () => {
  const p = await mount();
  await p.click("edit");
  expect(p.$<HTMLInputElement>('[data-f="password"]').placeholder).toBe("Saved");
  await p.submit();
  expect(p.calls[0]).toEqual(["save", { id: "c1", url: "host:1521/XE", user: "app", name: "Dev", readOnlyAccount: true }]);
  expect(p.notices).toEqual(["Connection saved."]);
  await p.click("edit");
  p.type("password", "s3cret");
  await p.submit();
  expect((p.calls[1]![1] as { password: string }).password).toBe("s3cret");
});

test("a taken name is refused in the form, ignoring case", async () => {
  const p = await mount();
  await p.click("add");
  p.type("name", "DEV");
  p.type("url", "host:1521/XE");
  await p.submit();
  expect(p.$("#dc-err").textContent).toBe("This name is already used.");
  expect(p.calls).toEqual([]);
});

test("the limit of 100 shows on Save", async () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ ...seed, id: `c${i}`, name: `n${i}` }));
  const p = await mount({ list: many });
  await p.click("add");
  p.type("name", "one more");
  p.type("url", "host:1521/XE");
  await p.submit();
  expect(p.$("#dc-err").textContent).toBe("Too many connections.");
});

test("a server refusal is one line in the form, a failure goes to the error bar", async () => {
  const p = await mount({ fail: new RpcError(400, "invalid", "dbBadUser", "Bad user.") });
  await p.click("edit");
  await p.submit();
  expect(p.$("#dc-err").textContent).toBe("Bad user.");
  stop?.();
  const q = await mount({ fail: new RpcError(500, "internal", "secretsUnavailable", "The secret store is not available.") });
  await q.click("edit");
  await q.submit();
  expect(q.bars.at(-1)).toBe("The secret store is not available.");
});

test("Test shows the returned message until a field changes", async () => {
  const p = await mount();
  await p.click("edit");
  await p.click("test");
  expect(p.calls[0]).toEqual(["test", { id: "c1", url: "host:1521/XE", user: "app" }]);
  expect(p.$("#dc-test").textContent).toBe("Login failed: wrong user or password.");
  p.type("user", "other");
  expect(p.$("#dc-test").textContent).toBe("");
});

test("delete asks first", async () => {
  const no = await mount({ confirm: false });
  await no.click("delete");
  expect(no.calls).toEqual([]);
  stop?.();
  const yes = await mount();
  await yes.click("delete");
  expect(yes.calls).toEqual([["remove", "c1"]]);
  expect(yes.host.querySelector(".nc-empty")).toBeTruthy();
});

test("a changed form is guarded and Cancel asks before discarding", async () => {
  const p = await mount({ confirm: false });
  await p.click("edit");
  expect(draftGuards().some((g) => g.dirty())).toBe(false);
  p.type("name", "Changed");
  expect(draftGuards().some((g) => g.dirty())).toBe(true);
  await p.click("cancel");
  expect(p.$("#dc-form")).toBeTruthy();
});
