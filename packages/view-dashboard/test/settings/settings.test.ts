import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { provide } from "../../../ui/src/core/services";
import { settingsPages } from "../../../ui/src/core/registry";
import { pageOf, rowExtras } from "../../../ui/src/settings/row-extras";
import { fakeFetch, json, restoreFetch, stubBrowser } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import { CONNECTIONS_PAGE, registerDashboardSettings } from "../../src/ext/g10";
import { AUTO_MOVE_KEY, dashboardExtras } from "../../src/settings/rows";
import { validateConnection, emptyForm } from "../../src/settings/connections";
import { dashboardSettingsStrings as S } from "@kedalion/strings";

useDom();

const KEYS = [
  "dashboard.github.botLogin",
  "dashboard.github.rcMarker",
  "dashboard.github.keepApprovalsRepos",
  "dashboard.github.policyCheckPattern",
  "dashboard.tickets.columns",
  "dashboard.tickets.autoMoveColumns",
  "dashboard.tickets.jiraStatusMap",
  "dashboard.tickets.referencePattern",
  "dashboard.tickets.referenceLabel",
  "dashboard.endpoints.weatherGeocode",
  "dashboard.endpoints.weatherForecast",
  "dashboard.endpoints.fxDaily",
  "dashboard.endpoints.fxLive",
  "dashboard.spellcheck.server",
];

const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await sleep();
  expect(cond()).toBe(true);
};

let confirmCalls: { title: string }[] = [];
let confirmAnswer = true;

beforeAll(() => {
  stubBrowser("http://127.0.0.1:27610/");
  provide("ask", {
    confirm: async (o) => {
      confirmCalls.push(o);
      return { ok: confirmAnswer };
    },
    file: async () => undefined,
  });
  provide("notify", { toast() {}, notice() {}, errorBar() {} });
});
beforeEach(() => {
  confirmCalls = [];
  confirmAnswer = true;
});
afterEach(() => restoreFetch());

const conn = { id: "aaaaaaaaaaaa", type: "jira", name: "Work Jira", baseUrl: "https://x.atlassian.net", user: "me@x.io", hasToken: true };

function mountPage(): { host: HTMLElement; off: () => void } {
  const off = registerDashboardSettings();
  const page = settingsPages.get().find((p) => p.id === CONNECTIONS_PAGE)!;
  const host = document.createElement("div");
  document.body.append(host);
  const stop = page.mount!(host);
  return {
    host,
    off: () => {
      stop();
      off();
    },
  };
}

test("every dashboard.* key has a row extra on the dashboard page", () => {
  const off = registerDashboardSettings();
  for (const k of KEYS) {
    expect(rowExtras[k]).toBeDefined();
    expect(pageOf(k)).toBe("dashboard");
    expect(rowExtras[k]!.description).toBeTruthy();
  }
  expect(Object.keys(dashboardExtras()).sort()).toEqual([...KEYS].sort());
  expect(rowExtras["dashboard.tickets.columns"]!.kind).toBe("list");
  expect(rowExtras["dashboard.tickets.jiraStatusMap"]!.kind).toBe("map");
  expect(settingsPages.get().map((p) => p.id)).toContain("dashboard");
  off();
  expect(rowExtras["dashboard.tickets.columns"]).toBeUndefined();
});

test("auto-move row offers the board columns and saves the whole object", () => {
  const host = document.createElement("div");
  const saved: unknown[] = [];
  const cols = ["Open", "Done"];
  const value = { openPr: "Open", readyToMerge: "", merged: "Gone" };
  dashboardExtras()[AUTO_MOVE_KEY]!.custom!(host, {
    key: AUTO_MOVE_KEY,
    value,
    get: (k) => (k === "dashboard.tickets.columns" ? cols : value),
    save: async (v) => void saved.push(v),
  });
  expect(host.querySelectorAll("select").length).toBe(3);
  expect(host.querySelector(".ds-warn")!.textContent).toBe(S.autoMoveNotColumn);
  const sel = host.querySelector<HTMLSelectElement>('[data-rule="readyToMerge"]')!;
  sel.value = "Done";
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  expect(saved).toEqual([{ openPr: "Open", readyToMerge: "Done", merged: "Gone" }]);
});

test("an invalid URL is rejected with the spec text", () => {
  const f = { ...emptyForm(), name: "x", baseUrl: "ftp://nope" };
  expect(validateConnection(f, 0)).toBe("Enter a valid http(s) address.");
  expect(validateConnection({ ...f, name: " " }, 0)).toBe("Enter a name.");
  expect(validateConnection({ ...f, baseUrl: "https://a.b/" }, 50)).toBe("Too many connections.");
  expect(validateConnection({ ...f, baseUrl: "https://a.b/" }, 0)).toBe("");
});

test("saving a connection never echoes the token and the form clears it", async () => {
  const f = fakeFetch((c) => {
    if (c.path.endsWith("dashboard.connections.list")) return json(200, []);
    if (c.path.endsWith("dashboard.connections.save")) return json(200, { ...conn, hasToken: true });
    return json(404, {});
  });
  const { host, off } = mountPage();
  await sleep();
  host.querySelector<HTMLElement>('[data-act="add"]')!.click();
  const set = (k: string, v: string) => {
    const el = host.querySelector<HTMLInputElement>(`[data-f="${k}"]`)!;
    el.value = v;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  set("name", "Work Jira");
  set("baseUrl", "https://x.atlassian.net/");
  set("token", "s3cret-token");
  host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await waitFor(() => f.calls.some((c) => c.path.endsWith("save")));
  const save = f.calls.find((c) => c.path.endsWith("save"))!;
  expect((save.body as { baseUrl: string }).baseUrl).toBe("https://x.atlassian.net");
  await waitFor(() => host.querySelector('[data-act="add"]') !== null);
  expect(host.innerHTML).not.toContain("s3cret-token");
  host.querySelector<HTMLElement>('[data-act="edit"]')!.click();
  expect(host.querySelector<HTMLInputElement>('[data-f="token"]')!.value).toBe("");
  expect(host.innerHTML).not.toContain("s3cret-token");
  off();
});

test("test result is shown for a connection", async () => {
  fakeFetch((c) => {
    if (c.path.endsWith("dashboard.connections.list")) return json(200, [conn]);
    if (c.path.endsWith("dashboard.connections.test")) return json(200, { ok: true, user: "Ada" });
    return json(404, {});
  });
  const { host, off } = mountPage();
  await waitFor(() => host.querySelector('[data-act="test"]') !== null);
  host.querySelector<HTMLElement>('[data-act="test"]')!.click();
  await waitFor(() => host.querySelector("[data-test-result]")!.textContent === "Connected as Ada.");
  off();
});

test("a failed test shows the error message", async () => {
  fakeFetch((c) => {
    if (c.path.endsWith("dashboard.connections.list")) return json(200, [conn]);
    return json(200, { ok: false, error: { code: "source-auth", message: "The service rejected the token." } });
  });
  const { host, off } = mountPage();
  await waitFor(() => host.querySelector('[data-act="test"]') !== null);
  host.querySelector<HTMLElement>('[data-act="test"]')!.click();
  await waitFor(() => host.querySelector("[data-test-result]")!.textContent === "The service rejected the token.");
  expect(host.querySelector(".ds-conn-line")!.textContent).toContain("test failed");
  off();
});

test("delete asks first and only deletes when confirmed", async () => {
  const f = fakeFetch((c) => {
    if (c.path.endsWith("dashboard.connections.list")) return json(200, [conn]);
    if (c.path.endsWith("dashboard.connections.delete")) return json(200, { ok: true });
    return json(404, {});
  });
  const { host, off } = mountPage();
  await waitFor(() => host.querySelector('[data-act="delete"]') !== null);
  confirmAnswer = false;
  host.querySelector<HTMLElement>('[data-act="delete"]')!.click();
  await waitFor(() => confirmCalls.length === 1);
  expect(confirmCalls[0]!.title).toBe('Delete "Work Jira"?');
  await sleep(20);
  expect(f.calls.some((c) => c.path.endsWith("delete"))).toBe(false);
  confirmAnswer = true;
  host.querySelector<HTMLElement>('[data-act="delete"]')!.click();
  await waitFor(() => f.calls.some((c) => c.path.endsWith("delete")));
  await waitFor(() => host.querySelector('[data-act="delete"]') === null);
  off();
});
