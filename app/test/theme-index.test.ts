import { describe, expect, test } from "bun:test";
import { themeIndex } from "../server/static";

const HTML = "<html><head></head><body></body></html>";

describe("themeIndex", () => {
  test("defaults: auto theme, no density, mini rail", () => {
    const out = themeIndex(HTML, undefined);
    expect(out).toContain('<html data-theme="auto" data-rail="mini">');
    expect(out).not.toContain("data-density");
    expect(out).not.toContain("data-nightshift");
    expect(out).not.toContain("data-motion");
    expect(out).not.toContain("data-palette");
  });

  test("emits Nocturne attributes from the appearance settings", () => {
    const out = themeIndex(HTML, { depth: "ink", density: "compact", nightShift: true, reduceMotion: "on", menuLabels: true, syntaxTheme: "nocturne-tinted" });
    expect(out).toContain('data-palette="tinted"');
    expect(out).toContain('data-theme="ink"');
    expect(out).toContain('data-density="compact"');
    expect(out).toContain('data-nightshift=""');
    expect(out).toContain('data-motion="reduce"');
    expect(out).not.toContain("data-rail");
    expect(out).toContain("color-scheme:dark");
  });

  test("invalid values fall back", () => {
    const out = themeIndex(HTML, { depth: "neon", density: "huge", reduceMotion: "auto" });
    expect(out).toContain('data-theme="auto"');
    expect(out).not.toContain("data-density");
    expect(out).not.toContain("data-motion");
  });
});
