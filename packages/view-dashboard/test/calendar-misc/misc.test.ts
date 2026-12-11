import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { barTone, healthTone, parseLinks, renderLinks, renderSystem, systemRows } from "../../src/panels/misc/basic";
import { applyFixes, languageOptions } from "../../src/panels/misc/spell";
import { applyToast, createLogPanel, type LogEntry } from "../../src/panels/misc/log";
import type { PanelCtx } from "../../src/types";

useDom();

describe("links parser", () => {
  test("label | url, bare url, comments, blank lines, non-http skipped, last bar splits", () => {
    const text = ["Jira | https://jira.test", "https://bare.test", "# comment", "", "bad | ftp://x", "a | b | https://c.test", "tpl | {{base}}/x"].join("\n");
    expect(parseLinks(text)).toEqual([
      { label: "Jira", url: "https://jira.test" },
      { label: "https://bare.test", url: "https://bare.test" },
      { label: "a | b", url: "https://c.test" },
    ]);
  });

  test("templates are kept only when asked", () => {
    expect(parseLinks("{{base}}/health", { templates: true })).toHaveLength(1);
    expect(parseLinks("{{base}}/health")).toHaveLength(0);
  });

  test("renders anchors in the panel:links scope for list and tiles", () => {
    for (const layout of ["list", "tiles"]) {
      const root = renderLinks({ items: "A | https://a.test", layout });
      expect(root.getAttribute("data-link-scope")).toBe("panel:links");
      expect(root.querySelector("a")?.getAttribute("href")).toBe("https://a.test");
    }
  });
});

describe("system tones", () => {
  test("above 70 warn, above 90 crit", () => {
    expect(barTone(70)).toBe("ok");
    expect(barTone(70.1)).toBe("warn");
    expect(barTone(90)).toBe("warn");
    expect(barTone(90.1)).toBe("crit");
  });

  test("rows use the used share of cpu, memory and disk; uptime stays neutral", () => {
    const GB = 1024 ** 3;
    const rows = systemRows({ cpu: 95, memory: { usedBytes: 8 * GB, totalBytes: 10 * GB }, disk: { freeBytes: 50 * GB, totalBytes: 100 * GB }, uptimeSec: 90_000 }, ["cpu", "memory", "disk", "uptime"]);
    expect(rows.map((r) => r.tone)).toEqual(["crit", "warn", "ok", undefined]);
    expect(rows[3]?.text).toBe("1 d 1 h");
  });

  test("tiles mark warn and crit", () => {
    const GB = 1024 ** 3;
    const el = renderSystem({ layout: "tiles", show: ["cpu", "memory"] }, { cpu: 95, memory: { usedBytes: 8 * GB, totalBytes: 10 * GB }, disk: null, uptimeSec: 5 });
    expect([...el.querySelectorAll(".cm-tile")].map((t) => t.getAttribute("data-t"))).toEqual(["crit", "warn"]);
  });

  test("url health tone", () => {
    expect(healthTone({ ok: true, latencyMs: 100 })).toBe("ok");
    expect(healthTone({ ok: true, latencyMs: 2000 })).toBe("warn");
    expect(healthTone({ ok: false, latencyMs: 0 })).toBe("crit");
    expect(healthTone({ ok: true, latencyMs: 10, error: "timeout" })).toBe("crit");
  });
});

describe("notification log", () => {
  const entry = (n: number): LogEntry => ({ id: `t${n}`, view: "dashboard", title: `T${n}`, body: "b", muted: false, time: n });

  test("a push puts the entry on top, the initial list replaces", () => {
    const log = applyToast([entry(1)], entry(2));
    expect(log.map((e) => e.id)).toEqual(["t2", "t1"]);
    expect(applyToast(log, [entry(5), entry(4)]).map((e) => e.id)).toEqual(["t5", "t4"]);
  });

  test("shows max rows, newest first, from topic pushes", () => {
    let push: (d: unknown) => void = () => {};
    const panel = createLogPanel((_t, fn) => {
      push = fn;
      return () => {};
    });
    const body = document.createElement("div");
    const ctx = { config: { max: 3 }, openSide() {} } as unknown as PanelCtx;
    panel.mount(body, ctx);
    for (let i = 1; i <= 5; i++) push(entry(i));
    expect([...body.querySelectorAll(".cm-logrow")].map((r) => r.getAttribute("data-id"))).toEqual(["t5", "t4", "t3"]);
  });
});

describe("spellcheck helpers", () => {
  test("language options: auto, English, valid configured codes", () => {
    const l = languageOptions("pt-BR | Português\nbad code | x\nnl | Nederlands\nnl | dup");
    expect(l.map((x) => x.value)).toEqual(["auto", "en-US", "pt-BR", "nl"]);
  });

  test("fixes apply right to left and skip overlaps", () => {
    const text = "Ther are two mistake";
    const fixed = applyFixes(text, [
      { kind: "spelling", offset: 0, text: "Ther", fix: "There", alternatives: [], reason: "" },
      { kind: "grammar", offset: 13, text: "mistake", fix: "mistakes", alternatives: [], reason: "" },
      { kind: "style", offset: 14, text: "istake", fix: "X", alternatives: [], reason: "" },
    ]);
    expect(fixed).toBe("There are two mX");
    expect(applyFixes(text, [{ kind: "grammar", offset: 13, text: "mistake", fix: "mistakes", alternatives: [], reason: "" }])).toBe("Ther are two mistakes");
  });
});
