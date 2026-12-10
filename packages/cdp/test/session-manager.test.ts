import { expect, test } from "bun:test";
import { createFakeClient } from "../src/fake";
import { createSessionManager } from "../src/session-manager";

const setup = () => {
  const client = createFakeClient({ "Target.attachToTarget": (p) => ({ sessionId: `s-${p.targetId}` }) });
  const manager = createSessionManager(client, { fallbackMs: 10 });
  return { client, manager };
};

test("start sets auto-attach on the browser and on each attached session", async () => {
  const { client, manager } = setup();
  await manager.start();
  expect(client.calls.find((c) => c.method === "Target.setAutoAttach")).toMatchObject({ params: { autoAttach: true, flatten: true, waitForDebuggerOnStart: false } });
  expect(client.calls.some((c) => c.method === "Target.setDiscoverTargets")).toBe(true);
  await manager.attach("p1");
  expect(client.calls.some((c) => c.method === "Target.setAutoAttach" && c.sessionId === "s-p1")).toBe(true);
});

test("tree follows attached and detached events with parent, kind and label", async () => {
  const { client, manager } = setup();
  const seen: string[] = [];
  manager.on("attached", (n) => seen.push(`+${n.id}`));
  manager.on("detached", (n) => seen.push(`-${n.id}`));
  await manager.attach("p1");
  client.emit("Target.attachedToTarget", { sessionId: "c1", targetInfo: { targetId: "f1", type: "iframe", url: "https://x.test" } }, "s-p1");
  expect(manager.tree()).toEqual([
    { id: "s-p1", kind: "page", label: "page", targetId: "p1" },
    { id: "c1", parent: "s-p1", kind: "iframe", label: "iframe https://x.test", targetId: "f1" },
  ]);
  client.emit("Target.targetInfoChanged", { targetInfo: { targetId: "f1", type: "iframe", url: "https://y.test" } });
  expect(manager.tree()[1]!.label).toBe("iframe https://y.test");
  client.emit("Target.detachedFromTarget", { sessionId: "s-p1" });
  expect(manager.tree()).toEqual([]);
  expect(seen).toEqual(["+s-p1", "+c1", "-c1", "-s-p1"]);
});

test("an auto-attached page is reused by attach and a duplicate session is detached", async () => {
  const { client, manager } = setup();
  client.emit("Target.attachedToTarget", { sessionId: "auto", targetInfo: { targetId: "p1", type: "page" } });
  expect(await manager.attach("p1")).toBe("auto");
  expect(client.methods().filter((m) => m === "Target.attachToTarget")).toHaveLength(0);
  client.emit("Target.attachedToTarget", { sessionId: "dup", targetInfo: { targetId: "p1", type: "page" } });
  expect(client.calls.find((c) => c.method === "Target.detachFromTarget")).toMatchObject({ params: { sessionId: "dup" } });
  expect(manager.tree()).toHaveLength(1);
});

test("enable and release are refcounted per session and domain", async () => {
  const { client, manager } = setup();
  await manager.enable("s", "Debugger");
  await manager.enable("s", "Debugger");
  await manager.enable("s", "Fetch", { patterns: [] });
  expect(client.methods("s")).toEqual(["Debugger.enable", "Fetch.enable"]);
  await manager.release("s", "Debugger");
  expect(client.methods("s")).not.toContain("Debugger.disable");
  await manager.release("s", "Debugger");
  expect(client.methods("s")).toContain("Debugger.disable");
  await manager.enable("s", "Debugger");
  expect(client.methods("s").filter((m) => m === "Debugger.enable")).toHaveLength(2);
});

test("a frame target without a child session is attached explicitly after the fallback delay", async () => {
  const { client, manager } = setup();
  await manager.attach("p1");
  client.emit("Target.targetCreated", { targetInfo: { targetId: "f1", type: "iframe", url: "https://x.test", openerId: "p1" } });
  await new Promise((r) => setTimeout(r, 40));
  expect(client.calls.filter((c) => c.method === "Target.attachToTarget" && c.params.targetId === "f1")).toHaveLength(1);
  expect(manager.tree().find((n) => n.id === "s-f1")).toMatchObject({ parent: "s-p1", kind: "iframe" });
  expect(client.calls.some((c) => c.method === "Target.setAutoAttach" && c.sessionId === "s-f1")).toBe(true);
});

test("no explicit attach when the child session appeared in time, or the opener is unknown", async () => {
  const { client, manager } = setup();
  await manager.attach("p1");
  client.emit("Target.targetCreated", { targetInfo: { targetId: "f1", type: "iframe", openerId: "p1" } });
  client.emit("Target.attachedToTarget", { sessionId: "c1", targetInfo: { targetId: "f1", type: "iframe" } }, "s-p1");
  client.emit("Target.targetCreated", { targetInfo: { targetId: "f2", type: "iframe", openerId: "other" } });
  await new Promise((r) => setTimeout(r, 40));
  expect(client.calls.filter((c) => c.method === "Target.attachToTarget" && c.params.targetId !== "p1")).toHaveLength(0);
});
