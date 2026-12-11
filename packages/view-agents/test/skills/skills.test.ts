import { describe, expect, test } from "bun:test";
import type { SkillEntry } from "@kedalion/contract/agents";
import { useDom } from "../../../ui/test/dom";
import type { AgentsCtx } from "../../src/ctx";
import { mountSkillsPage } from "../../src/skills";
import { signal } from "../../../ui/src/core/signal";
import { defaultUiState } from "../../src/ctx";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const e = (name: string, kind: "skill" | "agent", state: SkillEntry["state"], source: "global" | "project" = "global"): SkillEntry => ({
  name,
  kind,
  description: `${name} description`,
  state,
  source,
  details: { file: `/s/${name}.md`, modified: 0, fields: { model: "opus" } },
});

const ENTRIES = [e("zeta", "skill", "on"), e("Alpha", "skill", "on", "project"), e("beta", "skill", "off"), e("helper", "agent", null)];

function setup(skills: SkillEntry[] | "fail" = ENTRIES) {
  const calls: { name: string; input: unknown }[] = [];
  const ui = signal(defaultUiState());
  const ctx = {
    ui,
    focus: signal(null),
    call: async (name: string, input: unknown) => {
      calls.push({ name, input });
      if (name === "skills") {
        if (skills === "fail") throw new Error("x");
        return { skills };
      }
      return { accounts: [{ id: "a", label: "me@x.com" }], active: "a" };
    },
  } as unknown as AgentsCtx;
  const copied: string[] = [];
  const notices: string[] = [];
  const el = document.createElement("div");
  document.body.append(el);
  const stop = mountSkillsPage(el, ctx, { copy: (t) => void copied.push(t), notify: { notice: (t: string) => void notices.push(t) } });
  return { el, calls, copied, notices, stop, ui };
}

describe("skills page", () => {
  test("lists skills in state groups sorted by name, with a project badge", async () => {
    const t = setup();
    await flush();
    const heads = [...t.el.querySelectorAll("h3.nc-label")].map((h) => h.textContent);
    expect(heads).toEqual(["On (2)", "Off (1)"]);
    const names = [...t.el.querySelectorAll(".ag-skname")].map((n) => n.textContent?.trim());
    expect(names).toEqual(["Alpha project", "zeta", "beta"]);
    expect(t.el.textContent).toContain("me@x.com · Global");
    t.stop();
  });

  test("Agents tab shows agents without groups", async () => {
    const t = setup();
    await flush();
    const radio = t.el.querySelector<HTMLInputElement>('input[value="agents"]')!;
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
    expect(t.el.querySelectorAll("h3.nc-label").length).toBe(0);
    expect([...t.el.querySelectorAll(".ag-skname")].map((n) => n.textContent)).toEqual(["helper"]);
    t.stop();
  });

  test("a row toggles its details and Copy path copies the file", async () => {
    const t = setup();
    await flush();
    t.el.querySelector<HTMLElement>('[data-sk="toggle"]')!.click();
    expect(t.el.querySelector(".ag-skdet")?.textContent).toContain("opus");
    t.el.querySelector<HTMLElement>('[data-sk="path"]')!.click();
    await flush();
    expect(t.copied).toEqual(["/s/Alpha.md"]);
    expect(t.notices).toEqual(["Path copied"]);
    t.stop();
  });

  test("failure shows Retry; the focused project is passed as folder", async () => {
    const t = setup("fail");
    await flush();
    expect(t.el.querySelector('[data-sk="retry"]')).not.toBeNull();
    t.stop();
    const u = setup();
    await flush();
    u.ui.set({ ...u.ui.get(), activeProject: "C:/p/app" });
    await flush();
    expect(u.calls.filter((c) => c.name === "skills").map((c) => c.input)).toEqual([{}, { folder: "C:/p/app" }]);
    expect(u.el.textContent).toContain("me@x.com · app");
    u.stop();
  });

  test("empty list says so", async () => {
    const t = setup([]);
    await flush();
    expect(t.el.textContent).toContain("No skills found.");
    t.stop();
  });
});
