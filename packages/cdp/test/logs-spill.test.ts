import { expect, test } from "bun:test";
import { createFakeClient } from "../src/fake";
import { type BodySpill, createNetworkLog } from "../src/logs";

const emit = (c: ReturnType<typeof createFakeClient>, ev: string, p: any) => c.emit(ev, p, "s");
const tick = () => new Promise((r) => setTimeout(r, 0));

const memorySpill = () => {
  const store = new Map<string, string>();
  const spill: BodySpill = { put: (k, t) => void store.set(k, t), get: (k) => store.get(k), drop: (k) => void store.delete(k) };
  return { store, spill };
};

const request = async (client: ReturnType<typeof createFakeClient>, name: string, body: string) => {
  client.handlers["Network.getResponseBody"] = () => ({ body, base64Encoded: false });
  emit(client, "Network.requestWillBeSent", { requestId: name, request: { method: "GET", url: `http://x/${name}` }, type: "XHR", timestamp: 1 });
  emit(client, "Network.responseReceived", { requestId: name, response: { status: 200, mimeType: "text/plain", headers: {} }, type: "XHR" });
  emit(client, "Network.loadingFinished", { requestId: name, encodedDataLength: body.length, timestamp: 2 });
  await tick();
};

test("spill moves bodies out of memory and recorded reads them back", async () => {
  const client = createFakeClient();
  const { store, spill } = memorySpill();
  const net = createNetworkLog(client.session("s"), { spill });
  await request(client, "a", "AAAA");
  await request(client, "b", "BBBB");
  expect(net.residentBodies()).toEqual([
    { id: 1, bytes: 8 },
    { id: 2, bytes: 8 },
  ]);
  const before = net.byteSize();
  expect(net.spill(1)).toBe(8);
  expect(net.byteSize()).toBeLessThan(before);
  expect(store.size).toBe(1);
  expect(net.residentBodies()).toEqual([{ id: 2, bytes: 8 }]);
  expect(net.recorded(1)).toEqual({ body: "AAAA" });
  expect(net.spill(1)).toBe(0);
  client.handlers["Network.getResponseBody"] = () => {
    throw new Error("gone");
  };
  expect((await net.detail(1))!.body).toBe("AAAA");
});

test("evicted, cleared and disposed entries drop their spilled bodies", async () => {
  const client = createFakeClient();
  const { store, spill } = memorySpill();
  const net = createNetworkLog(client.session("s"), { cap: 2, spill });
  await request(client, "a", "AAAA");
  net.spill(1);
  expect(store.size).toBe(1);
  await request(client, "b", "BBBB");
  await request(client, "c", "CCCC");
  expect(store.size).toBe(0);
  net.spill(2);
  net.spill(3);
  expect(store.size).toBe(2);
  net.clear();
  expect(store.size).toBe(0);
  await request(client, "d", "DDDD");
  net.spill(4);
  net.dispose();
  expect(store.size).toBe(0);
});

test("without a spill store nothing moves", async () => {
  const client = createFakeClient();
  const net = createNetworkLog(client.session("s"));
  await request(client, "a", "AAAA");
  expect(net.spill(1)).toBe(0);
  expect(net.recorded(1)).toEqual({ body: "AAAA" });
});
