import { afterAll, beforeAll, expect, test } from "bun:test";
import type { LayoutState, PanelKind } from "@kedalion/contract/dashboard";
import { dashboardKinds } from "../../../dashboard/src/ext/g19";
import { views, settingsPages } from "../../../ui/src/core/registry";
import { provide } from "../../../ui/src/core/services";
import { connect, disconnect } from "../../../ui/src/core/socket";
import { FakeWebSocket, fakeFetch, installFakeWebSocket, json, restoreFetch, restoreWebSocket, stubBrowser, waitFor } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import { panelRenderer, registerDashboardView, registerPanel, registeredKinds } from "../../src/index";
import type { SourceState } from "../../src/types";

useDom();

const kinds: PanelKind[] = dashboardKinds();
const state: LayoutState = {
  active: "l1",
  layouts: [
    {
      id: "l1",
      name: "Main",
      items: kinds.map((k, i) => ({ id: `${k.id}-${i}`, kind: k.id, x: 0, y: 0, w: k.size.w, h: k.size.h })),
    },
  ],
};
const watched = kinds.find((k) => k.source)!;
const updates: { data: unknown; state: SourceState | undefined }[] = [];
const last = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
let off: () => void = () => {};
let unmount: () => void = () => {};

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  stubBrowser("http://127.0.0.1:27610/#/dashboard");
  installFakeWebSocket();
  provide("notify", { toast: () => {}, notice: () => {}, errorBar: () => {} });
  provide("ask", { confirm: async () => ({ ok: true }), file: async () => undefined });
  fakeFetch((call) => {
    const b = call.body as Record<string, unknown> | undefined;
    switch (call.path) {
      case "/api/socket.ticket":
        return json(200, { ticket: "t" });
      case "/api/dashboard.kinds":
        return json(200, { kinds });
      case "/api/dashboard.layouts.get":
        return json(200, { state, unreadable: false });
      case "/api/dashboard.presets.get":
        return json(200, []);
      case "/api/collectors.register":
        return json(200, { key: `k-${String(b!.source)}` });
      default:
        return json(200, {});
    }
  });
  disconnect();
  connect();
});

afterAll(() => {
  unmount();
  off();
  restoreFetch();
  restoreWebSocket();
});

test("the view mounts with a panel of every kind, a topic push reaches a panel and the Settings page is registered", async () => {
  off = registerDashboardView();
  for (const k of kinds) expect(registeredKinds()).toContain(k.id);

  const original = panelRenderer(watched.id)!;
  registerPanel({
    kind: watched.id,
    mount(body, ctx) {
      const h = original.mount(body, ctx);
      return {
        ...h,
        update(data, st) {
          updates.push({ data, state: st });
          try {
            h.update(data, st);
          } catch {
            // the renderer may reject the fake payload; the push itself is what is checked
          }
        },
      };
    },
  });

  const def = views.get().find((v) => v.id === "dashboard");
  expect(def?.icon).toBe("dashboard-eye");
  const el = document.createElement("div");
  document.body.append(el);
  await waitFor(() => FakeWebSocket.instances.length > 0);
  last().open();
  unmount = def!.mount(el);

  await waitFor(() => el.querySelectorAll("section[data-kind]").length === kinds.length);
  expect(el.textContent).not.toContain("is not available in this version");
  expect(el.textContent).not.toContain("Not implemented yet");

  const key = `k-${watched.source}`;
  await waitFor(() => last().sent.some((m) => m.topic === `collector.${key}`));
  const before = updates.length;
  last().message({ topic: `collector.${key}`, data: { pushed: 1 } });
  expect(updates.length).toBeGreaterThan(before);
  expect(updates[updates.length - 1]!.data).toEqual({ pushed: 1 });

  expect(settingsPages.get().some((p) => p.id === "dashboard")).toBe(true);
});
