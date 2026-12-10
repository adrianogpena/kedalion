import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeClient } from "@kedalion/cdp";
import { createEventStore } from "../../src/events/store";

const roots: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "kd-events-"));
  roots.push(d);
  return d;
};
afterEach(() => {
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const request = async (client: ReturnType<typeof createFakeClient>, name: string, body: string) => {
  client.handlers["Network.getResponseBody"] = () => ({ body, base64Encoded: false });
  client.emit("Network.requestWillBeSent", { requestId: name, request: { method: "GET", url: `http://x/${name}` }, type: "XHR", timestamp: 1 }, "s");
  client.emit("Network.responseReceived", { requestId: name, response: { status: 200, mimeType: "text/plain", headers: {} }, type: "XHR" }, "s");
  client.emit("Network.loadingFinished", { requestId: name, encodedDataLength: body.length, timestamp: 2 }, "s");
  await tick();
};

test("creation wipes the old spill dir", () => {
  const dir = join(tmp(), "browser-spill");
  createEventStore({ dir });
  writeFileSync(join(dir, "old-1.json"), "x");
  createEventStore({ dir });
  expect(readdirSync(dir)).toEqual([]);
});

test("bodies above the budget spill to 0600 files and read back; drop frees them", async () => {
  const dir = join(tmp(), "browser-spill");
  const store = createEventStore({ dir, budgetBytes: 3000 });
  const client = createFakeClient();
  const ev = store.attach("t1", client.session("s"));
  expect(store.get("t1")).toBe(ev);
  const body = "z".repeat(1000);
  for (const n of ["a", "b", "c", "d"]) await request(client, n, body + n);
  const files = readdirSync(dir);
  expect(files.length).toBeGreaterThan(0);
  expect(ev.bytes()).toBeLessThanOrEqual(3000 + 600);
  if (process.platform !== "win32") {
    expect(statSync(join(dir, files[0]!)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  }
  expect(ev.network.recorded(1)!.body).toBe(body + "a");
  expect(ev.network.recorded(4)!.body).toBe(body + "d");
  store.drop("t1");
  expect(readdirSync(dir)).toEqual([]);
  expect(store.get("t1")).toBeUndefined();
});

test("no spill below the budget; clear frees every tab", async () => {
  const dir = join(tmp(), "browser-spill");
  const store = createEventStore({ dir });
  const client = createFakeClient();
  store.attach("t1", client.session("s"));
  await request(client, "a", "small");
  expect(readdirSync(dir)).toEqual([]);
  store.clear();
  expect(store.get("t1")).toBeUndefined();
  expect(existsSync(dir)).toBe(true);
});
