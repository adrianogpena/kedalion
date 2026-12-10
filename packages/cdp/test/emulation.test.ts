import { expect, test } from "bun:test";
import { applyEmulation, DEVICE_PRESETS, NETWORK_CONDITIONS, resolveEmulation } from "../src/emulation";
import { createFakeClient } from "../src/fake";
import { startScreencast } from "../src/screencast";
import { originOf, setCookie } from "../src/storage";

test("device presets", () => {
  expect(DEVICE_PRESETS["iphone-14"]).toMatchObject({ width: 390, height: 844, dpr: 3, mobile: true });
  expect(DEVICE_PRESETS["pixel-7"]).toMatchObject({ width: 412, height: 915, dpr: 2.625, mobile: true });
  expect(DEVICE_PRESETS["ipad-air"]).toMatchObject({ width: 820, height: 1180, dpr: 2, mobile: true });
  expect(DEVICE_PRESETS.laptop).toMatchObject({ width: 1280, height: 800, dpr: 1, mobile: false });
  for (const k of ["iphone-14", "pixel-7", "ipad-air"]) expect(DEVICE_PRESETS[k]!.userAgent).toContain("Mobile");
});

test("network conditions in bytes per second", () => {
  expect(NETWORK_CONDITIONS.offline.offline).toBe(true);
  expect(NETWORK_CONDITIONS.slow3g).toEqual({ offline: false, latency: 2000, downloadThroughput: 6250, uploadThroughput: 6250 });
  expect(NETWORK_CONDITIONS.fast3g).toEqual({ offline: false, latency: 562, downloadThroughput: 180000, uploadThroughput: 84375 });
});

test("resolveEmulation: preset first, explicit fields override, clamps", () => {
  expect(resolveEmulation({ preset: "iphone-14", width: 500, network: "slow3g" })).toMatchObject({ preset: "iphone-14", width: 500, height: 844, dpr: 3, mobile: true, network: "slow3g" });
  expect(resolveEmulation({ width: 0, height: 99999, dpr: 50 })).toEqual({ width: 1, height: 10000, dpr: 10 });
  expect(resolveEmulation({ width: 300, height: 200 })).toEqual({ width: 300, height: 200, dpr: 1 });
  expect(resolveEmulation({ dpr: 0.2 }).dpr).toBe(1);
  expect(resolveEmulation({ locale: "pt-BR" })).toEqual({ locale: "pt-BR" });
  expect(() => resolveEmulation({ preset: "nope" })).toThrow("Unknown preset");
});

test("applyEmulation sends the parts and resets empty ones", async () => {
  const fake = createFakeClient();
  await applyEmulation(fake.session("s"), { userAgent: "UA", network: "offline", cacheDisabled: true });
  expect(fake.calls.find((c) => c.method === "Emulation.setUserAgentOverride")!.params).toEqual({ userAgent: "UA" });
  expect(fake.calls.find((c) => c.method === "Network.emulateNetworkConditions")!.params.offline).toBe(true);
  expect(fake.calls.find((c) => c.method === "Network.setCacheDisabled")!.params).toEqual({ cacheDisabled: true });
  expect(fake.calls.find((c) => c.method === "Emulation.setLocaleOverride")!.params).toEqual({});
});

test("startScreencast acks every frame and stops", () => {
  const fake = createFakeClient();
  const frames: string[] = [];
  const stop = startScreencast(fake.session("s"), { width: 100, height: 50, dpr: 2 }, (d) => frames.push(d));
  expect(fake.calls.find((c) => c.method === "Page.startScreencast")!.params).toMatchObject({ maxWidth: 200, maxHeight: 100, quality: 80 });
  fake.emit("Page.screencastFrame", { data: "AA", sessionId: 7, metadata: {} }, "s");
  expect(frames).toEqual(["AA"]);
  expect(fake.calls.at(-1)).toMatchObject({ method: "Page.screencastFrameAck", params: { sessionId: 7 } });
  stop();
  fake.emit("Page.screencastFrame", { data: "BB", sessionId: 8, metadata: {} }, "s");
  expect(frames).toEqual(["AA"]);
  expect(fake.calls.at(-1)!.method).toBe("Page.stopScreencast");
});

test("storage helpers", async () => {
  expect(originOf("https://a.test/x?y")).toBe("https://a.test");
  expect(originOf("about:blank")).toBeUndefined();
  const fake = createFakeClient({ "Network.setCookie": () => ({ success: false }) });
  await expect(setCookie(fake.session("s"), { name: "a", value: "b" }, "https://a.test/")).rejects.toThrow("rejected");
  expect(fake.calls[0]!.params).toEqual({ name: "a", value: "b", path: "/", url: "https://a.test/" });
});
