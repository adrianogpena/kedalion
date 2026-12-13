import type { BrowserEmulation } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { afterEach, describe, expect, test } from "bun:test";
import { DEVICE_PRESETS as SERVER } from "../../../cdp/src/emulation";
import { useDom } from "../../../ui/test/dom";
import { signal } from "../../../ui/src/core/signal";
import { mountDevice } from "../../src/devtools/panes/device";
import { DEVICE_PRESETS } from "../../src/devtools/presets";
import type { DevtoolsCtx, LogBook } from "../../src/devtools/types";
import { fakeCtx, tick } from "../state/fakes";

useDom();

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  document.body.replaceChildren();
});

async function mount() {
  const fake = fakeCtx({ replies: { "emulation.set": (input) => ({ emulation: input.emulation }) } });
  const el = document.createElement("div");
  document.body.append(el);
  const dt: DevtoolsCtx = { browser: fake.ctx, logs: {} as LogBook, frontend: signal(true), show: () => {} };
  disposers.push(mountDevice(el, dt, signal(true)));

  const show = (active: string) => fake.push({ type: "tabs", tabs: [{ id: "a" }, { id: "b" }] as BrowserTabInfo[], active });
  const emulate = (tab: string, emulation: BrowserEmulation | null) => fake.push({ type: "emulation", tab, emulation: emulation as Record<string, unknown> | null });
  show("a");
  await tick();

  const field = (name: string) => el.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  const type = (name: string, value: string) => {
    field(name).value = value;
    field(name).dispatchEvent(new Event("input", { bubbles: true }));
  };
  const press = async (selector: string) => {
    el.querySelector<HTMLButtonElement>(selector)!.click();
    await tick();
  };
  const apply = () => press("button[type=submit]");
  const reset = () => press("[data-reset]");
  const sent = () => fake.calls.filter((c) => c.name === "emulation.set").map((c) => c.input as { tab: string; emulation: BrowserEmulation | null });
  const net = () => el.querySelector<HTMLElement>(".br-dt-device-net")!;
  return { ...fake, el, show, emulate, field, type, apply, reset, sent, net };
}

describe("device pane", () => {
  test("lists the server presets", () => {
    const web = Object.fromEntries(DEVICE_PRESETS.map(({ id, name: _name, ...p }) => [id, p]));
    expect(web).toEqual(SERVER);
  });

  test("applies a preset, then a custom size without it", async () => {
    const m = await mount();
    m.type("preset", "pixel-7");
    await m.apply();
    expect(m.sent()[0]).toEqual({ tab: "a", emulation: { preset: "pixel-7", width: 412, height: 915, dpr: 2.625, mobile: true, userAgent: SERVER["pixel-7"]!.userAgent } });
    expect(m.notices).toEqual(["Emulation applied."]);

    m.type("width", "500");
    await m.apply();
    expect(m.sent()[1]!.emulation).toMatchObject({ width: 500, height: 915 });
    expect(m.sent()[1]!.emulation!.preset).toBeUndefined();
  });

  test("clamps numbers out of range and leaves out other invalid input", async () => {
    const m = await mount();
    m.type("width", "0");
    m.type("height", "99999");
    m.type("dpr", "50");
    await m.apply();
    expect(m.sent()[0]!.emulation).toEqual({ width: 1, height: 10000, dpr: 10, mobile: false });
    expect(m.field("width").value).toBe("1");

    m.type("width", "abc");
    m.type("locale", " pt-BR ");
    await m.apply();
    expect(m.sent()[1]!.emulation).toEqual({ locale: "pt-BR" });
  });

  test("follows a tool's change until there is unsaved input, and resets all", async () => {
    const m = await mount();
    m.emulate("a", { width: 800, height: 600, network: "slow3g", cacheDisabled: true });
    expect(m.field("width").value).toBe("800");
    expect(m.net().textContent).toBe("Network: slow3g, cache disabled");

    m.type("width", "700");
    m.emulate("a", { width: 900, height: 600 });
    expect(m.field("width").value).toBe("700");
    expect(m.net().hidden).toBe(true);

    await m.reset();
    expect(m.sent()[0]).toEqual({ tab: "a", emulation: null });
    expect(m.field("width").value).toBe("");
    expect(m.notices).toEqual(["Emulation cleared."]);
  });

  test("a tab change shows that tab and drops unsaved input", async () => {
    const m = await mount();
    m.emulate("b", { preset: "laptop", width: 1280, height: 800 });
    m.type("width", "700");
    m.show("b");
    expect(m.field("width").value).toBe("1280");
    expect(m.field("preset").value).toBe("laptop");
    m.show("a");
    expect(m.field("width").value).toBe("");
  });
});
