import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devWindowArgs, devWindowEnv } from "../src/dev-window";
import { buildWeb } from "../src/web";

describe("dev:window", () => {
  test("scratch home and port unless set", () => {
    expect(devWindowEnv({}, "/h")).toMatchObject({ KEDALION_HOME: join("/h", ".kedalion-dev"), KEDALION_PORT: "27611" });
    expect(devWindowEnv({ KEDALION_HOME: "/x", KEDALION_PORT: "1999" }, "/h")).toMatchObject({ KEDALION_HOME: "/x", KEDALION_PORT: "1999" });
  });

  test("runs in this console with a window", () => {
    expect(devWindowArgs("m.ts", [])).toEqual(["m.ts", "--dev", "--foreground"]);
    expect(devWindowArgs("m.ts", ["--dev"])).toEqual(["m.ts", "--foreground", "--dev"]);
  });
});

describe("web build", () => {
  test("bundles the placeholder page with no inline script", async () => {
    const root = mkdtempSync(join(tmpdir(), "kd-web-"));
    try {
      const real = join(import.meta.dir, "..", "..", "..");
      const { cpSync, symlinkSync } = await import("node:fs");
      cpSync(join(real, "app", "web", "index.html"), join(root, "app", "web", "index.html"));
      cpSync(join(real, "app", "web", "src"), join(root, "app", "web", "src"), { recursive: true });
      symlinkSync(join(real, "packages"), join(root, "packages"), "junction");
      symlinkSync(join(real, "app", "node_modules"), join(root, "app", "node_modules"), "junction");
      const r = await buildWeb(root);
      expect(r.ok).toBe(true);
      const html = readFileSync(join(root, "app", "web", "dist", "index.html"), "utf8");
      expect(html).toMatch(/<script[^>]+src=/);
      expect(html).not.toMatch(/<script(?![^>]*src=)[^>]*>\s*\S/);
      expect(readdirSync(join(root, "app", "web", "dist")).some((f) => f.endsWith(".js") || f === "assets")).toBe(true);
    } finally {
      rmSync(join(root, "packages"), { force: true });
      rmSync(join(root, "app", "node_modules"), { force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
