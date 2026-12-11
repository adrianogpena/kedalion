import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { mountAccountsPage } from "../../src/accounts";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const ACCOUNTS = [
  { id: ".claude", dir: "/h/.claude", label: "me@x.com", email: "me@x.com", isDefault: true, pending: false },
  { id: ".claude-work", dir: "/h/.claude-work", label: "work@x.com", email: "work@x.com", isDefault: false, pending: false },
];

function setup(over: Record<string, (input: any) => unknown> = {}) {
  const calls: { name: string; input: any }[] = [];
  let installed = false;
  const notices: string[] = [];
  const errors: (string | undefined)[] = [];
  const confirms: any[] = [];
  let confirmOk = true;
  const handlers: Record<string, (input: any) => unknown> = {
    "accounts.list": () => ({ accounts: ACCOUNTS, active: ".claude" }),
    "statusline.status": () => ({ accounts: { ".claude-work": { installed, previous: null } } }),
    "accounts.prefs.get": () => ({}),
    "accounts.prefs.put": (i) => ({ ok: true, prefs: i }),
    "statusline.install": () => {
      installed = true;
      return { ok: true };
    },
    "statusline.uninstall": () => {
      installed = false;
      return { ok: true };
    },
    "accounts.delete": () => ({ ok: true, wasActive: false }),
    "accounts.add": () => ({ ok: true, id: ".claude-new", linked: 4, unlinked: 0, skipped: 1, skippedDevMode: 1 }),
    "accounts.edit": () => ({ ok: true, shared: ["skills"] }),
    "calibration.put": () => ({ ok: true }),
    ...over,
  };
  const deps = {
    call: (async (name: string, input: unknown) => {
      calls.push({ name, input });
      const h = handlers[name];
      if (!h) throw new Error(`no ${name}`);
      return h(input);
    }) as any,
    ask: {
      confirm: async (o: unknown) => {
        confirms.push(o);
        return { ok: confirmOk };
      },
    },
    notify: { notice: (t: string) => void notices.push(t), errorBar: (_k: string, t: string | undefined) => void errors.push(t) },
    onTopic: () => () => {},
  };
  const el = document.createElement("div");
  document.body.append(el);
  const stop = mountAccountsPage(el, deps);
  return { el, calls, notices, errors, confirms, stop, setConfirm: (v: boolean) => (confirmOk = v) };
}

const card = (el: HTMLElement, id: string) => el.querySelector<HTMLElement>(`[data-acct="${id}"]`)!;
const slButton = (el: HTMLElement, id: string) => card(el, id).querySelector<HTMLButtonElement>("[data-sl] button")!;

describe("accounts page", () => {
  test("renders one card per account with marks and no delete on the default", async () => {
    const t = setup();
    await flush();
    expect(t.el.querySelectorAll("article.nc-acct").length).toBe(2);
    expect(card(t.el, ".claude").textContent).toContain("active");
    expect(card(t.el, ".claude").querySelector('[data-ac="delete"]')).toBeNull();
    expect(card(t.el, ".claude-work").querySelector('[data-ac="delete"]')).not.toBeNull();
    t.stop();
  });

  test("plan kind change puts the whole prefs map", async () => {
    const t = setup();
    await flush();
    const sel = card(t.el, ".claude-work").querySelector<HTMLSelectElement>("select[data-plan]")!;
    sel.value = "budget";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(t.calls.find((c) => c.name === "accounts.prefs.put")?.input).toEqual({ ".claude-work": { planKind: "budget" } });
    t.stop();
  });

  test("statusline install is busy while the call runs, then shows Installed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let installed = false;
    const t = setup({
      "statusline.status": () => ({ accounts: { ".claude-work": { installed, previous: null } } }),
      "statusline.install": async () => {
        await gate;
        installed = true;
        return { ok: true };
      },
    });
    await flush();
    slButton(t.el, ".claude-work").click();
    await flush();
    expect(slButton(t.el, ".claude-work").disabled).toBe(true);
    expect(t.calls.filter((c) => c.name === "statusline.install").length).toBe(1);
    release();
    await flush();
    expect(slButton(t.el, ".claude-work").disabled).toBe(false);
    expect(card(t.el, ".claude-work").textContent).toContain("Installed");
    expect(t.notices.some((n) => n.includes("Statusline installed"))).toBe(true);
    slButton(t.el, ".claude-work").click();
    await flush();
    expect(t.calls.some((c) => c.name === "statusline.uninstall" && c.input.account === ".claude-work")).toBe(true);
    t.stop();
  });

  test("shared settings failure shows the cant state with the reason", async () => {
    const t = setup({ "statusline.install": () => ({ ok: false, error: "sharedSettings" }) });
    await flush();
    slButton(t.el, ".claude-work").click();
    await flush();
    expect(card(t.el, ".claude-work").textContent).toContain("shared with another account");
    expect(slButton(t.el, ".claude-work").disabled).toBe(true);
    t.stop();
  });

  test("delete asks first and calls accounts.delete only when confirmed", async () => {
    const t = setup();
    await flush();
    t.setConfirm(false);
    card(t.el, ".claude-work").querySelector<HTMLElement>('[data-ac="delete"]')!.click();
    await flush();
    expect(t.confirms.length).toBe(1);
    expect(t.confirms[0].danger).toBe(true);
    expect(t.calls.some((c) => c.name === "accounts.delete")).toBe(false);
    t.setConfirm(true);
    card(t.el, ".claude-work").querySelector<HTMLElement>('[data-ac="delete"]')!.click();
    await flush();
    expect(t.calls.find((c) => c.name === "accounts.delete")?.input).toEqual({ id: ".claude-work" });
    expect(t.notices.some((n) => n.includes("deleted"))).toBe(true);
    t.stop();
  });

  test("delete refused with busy reports on the error bar", async () => {
    const t = setup({ "accounts.delete": () => ({ ok: false, error: "busy" }) });
    await flush();
    card(t.el, ".claude-work").querySelector<HTMLElement>('[data-ac="delete"]')!.click();
    await flush();
    expect(t.errors).toContain("Stop this account's sessions first");
    t.stop();
  });

  test("add sends the name and the ticked entries and reports the counts", async () => {
    const t = setup();
    await flush();
    t.el.querySelector<HTMLElement>('[data-ac="add"]')!.click();
    const name = t.el.querySelector<HTMLInputElement>("#aa-name")!;
    name.value = "claude-new";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    t.el.querySelector("form[data-form='add']")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(t.calls.find((c) => c.name === "accounts.add")?.input).toEqual({ name: "claude-new", share: ["skills", "agents", "commands", "CLAUDE.md"] });
    expect(t.notices).toContain(".claude-new: 4 linked, 1 skipped (needs developer mode)");
    t.stop();
  });

  test("add rejects a bad folder name without calling the server", async () => {
    const t = setup();
    await flush();
    t.el.querySelector<HTMLElement>('[data-ac="add"]')!.click();
    const name = t.el.querySelector<HTMLInputElement>("#aa-name")!;
    name.value = "bad name";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    t.el.querySelector("form[data-form='add']")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(t.calls.some((c) => c.name === "accounts.add")).toBe(false);
    expect(t.el.textContent).toContain("Use a plain folder name");
    t.stop();
  });

  test("calibration form validates and calls calibration.put", async () => {
    const t = setup();
    await flush();
    const form = card(t.el, ".claude-work").querySelector<HTMLFormElement>("form[data-calib]")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(t.calls.some((c) => c.name === "calibration.put")).toBe(false);
    const f2 = card(t.el, ".claude-work").querySelector<HTMLFormElement>("form[data-calib]")!;
    f2.querySelector<HTMLInputElement>('[name="amt"]')!.value = "12.5";
    f2.querySelector<HTMLInputElement>('[name="date"]')!.value = "2026-12-01";
    f2.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(t.calls.find((c) => c.name === "calibration.put")?.input).toEqual({ account: ".claude-work", actual: 12.5, effectiveFrom: "2026-12-01" });
    t.stop();
  });
});
