import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { commands } from "../../src/core/registry";
import { ask, notify } from "../../src/core/services";
import { connect, disconnect, pageId } from "../../src/core/socket";
import { mountOverlays } from "../../src/overlays";
import { relativeTime } from "../../src/overlays/notifications";
import { useDom } from "../dom";
import { FakeWebSocket, fakeFetch, installFakeWebSocket, json, restoreFetch, restoreWebSocket, stubBrowser, waitFor, type Call } from "../core/fakes";

useDom();

let root: HTMLElement;
let stop: (() => void) | undefined;
let calls: Call[];
let sock: FakeWebSocket;

beforeAll(() => stubBrowser("http://127.0.0.1:27610/"));

beforeEach(async () => {
  installFakeWebSocket();
  const f = fakeFetch((c) => (c.path === "/api/socket.ticket" ? json(200, { ticket: "t" }) : json(200, { ok: true, accepted: true })));
  calls = f.calls;
  root = document.createElement("div");
  document.body.appendChild(root);
  stop = mountOverlays(root);
  disconnect();
  connect();
  await waitFor(() => FakeWebSocket.instances.length > 0);
  sock = FakeWebSocket.instances[0]!;
  sock.open();
});

afterEach(() => {
  stop?.();
  disconnect();
  root.remove();
  restoreFetch();
  restoreWebSocket();
});

const answers = () => calls.filter((c) => c.path === "/api/ui.answer").map((c) => c.body);
const btn = (act: string) => root.querySelector(`[data-act="${act}"]`) as HTMLButtonElement;

test("provides notify: toast and notice render", () => {
  notify.toast({ level: "info", text: "hello" });
  notify.notice("Copied");
  notify.errorBar("k", "broken");
  expect(root.querySelector(".nc-toast-text")!.textContent).toBe("hello");
  expect(root.querySelector(".ov-notice")!.textContent).toBe("Copied");
  expect(root.querySelector(".ov-errbar .nc-banner-text")!.textContent).toBe("broken");
});

test("provides ask.confirm for page code", async () => {
  const p = ask.confirm({ title: "T", message: "M" });
  btn("ok").click();
  expect(await p).toEqual({ ok: true });
});

test("a ui.confirm question is answered through ui.answer with this page's id", async () => {
  sock.message({ topic: "ui.confirm", data: { id: "x1", title: "Q", message: "m", alt: { label: "Other" } } });
  await waitFor(() => root.querySelector("dialog") !== null);
  btn("alt").click();
  await waitFor(() => answers().length === 1);
  expect(answers()[0]).toEqual({ page: pageId, id: "x1", ok: true, choice: "alt" });
});

test("a withdrawn ui.confirm question closes the dialog", async () => {
  sock.message({ topic: "ui.confirm", data: { id: "x2", title: "Q", message: "m" } });
  await waitFor(() => root.querySelector("dialog") !== null);
  sock.message({ topic: "ui.confirm", data: { id: "x2", withdraw: true } });
  expect(root.querySelector("dialog")).toBeNull();
  expect(answers()).toEqual([]);
});

test("reports focus with ui.focus", async () => {
  await waitFor(() => calls.some((c) => c.path === "/api/ui.focus"));
  expect((calls.find((c) => c.path === "/api/ui.focus")!.body as { page: string }).page).toBe(pageId);
});

test("the notifications panel lists the last 20 with a muted chip and the command toggles it", async () => {
  const cmd = commands.get().find((c) => c.id === "app.notifications");
  expect(cmd?.keys).toEqual(["Ctrl+Alt+N"]);
  const panel = root.querySelector(".ov-notifs") as HTMLElement;
  expect(panel.hidden).toBe(true);
  expect(panel.textContent).toContain("No notifications.");
  for (let i = 0; i < 25; i++) {
    sock.message({ topic: "toast", data: { id: `n${i}`, view: i === 24 ? "agents" : "explorer", title: `T${i}`, body: "b", muted: i === 24, time: Date.now() } });
  }
  await cmd!.run();
  expect(panel.hidden).toBe(false);
  expect(panel.querySelectorAll(".ov-notif").length).toBe(20);
  expect(panel.querySelector(".ov-notif .ov-notif-title")!.textContent).toBe("T24");
  expect(panel.querySelectorAll('[data-role="muted"]').length).toBe(1);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(panel.hidden).toBe(true);
});

test("relative time reads in minutes, hours and days", () => {
  const now = 10_000_000_000;
  expect(relativeTime(now - 5000, now)).toBe("just now");
  expect(relativeTime(now - 5 * 60_000, now)).toBe("5 min ago");
  expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 h ago");
  expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2 d ago");
});
