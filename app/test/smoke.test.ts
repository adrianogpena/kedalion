import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeShellHost } from "@kedalion/platform/shell-host-fake";
import { run } from "../server/run";
import { createPlatformPort } from "../server/platform-port";
import { root, tempHome } from "./integration/harness";

setDefaultTimeout(60_000);

let home: { home: string; remove(): void };
beforeEach(() => {
  home = tempHome();
});
afterEach(() => home.remove());

describe("--smoke", () => {
  test("boots without a window, checks the steps, one request and one RPC, exits 0", async () => {
    const shell = createFakeShellHost();
    const exits: number[] = [];
    const lines: string[] = [];
    const r = await run(
      {
        home: home.home,
        flags: { smoke: true, port: 0 },
        root,
        platform: { ...createPlatformPort(home.home), showError() {} },
        exit: (c) => void exits.push(c),
        print: (m) => void lines.push(m),
      },
      shell,
    );
    expect(r.exitCode).toBe(0);
    expect(exits).toEqual([0]);
    expect(shell.windows).toEqual([]);
    expect(lines.join("\n")).toContain("Smoke ok: lock, listen");
  });

  test("a start that fails prints the message and exits 1", async () => {
    const shell = createFakeShellHost();
    const exits: number[] = [];
    const lines: string[] = [];
    writeFileSync(join(home.home, "kedalion.db"), "this is not a database");
    const r = await run(
      {
        home: home.home,
        flags: { smoke: true, port: 0 },
        root,
        platform: { ...createPlatformPort(home.home), showError() {} },
        exit: (c) => void exits.push(c),
        print: (m) => void lines.push(m),
      },
      shell,
    );
    expect(r.exitCode).toBe(1);
    expect(exits).toEqual([1]);
    expect(lines.join("\n")).toContain("kedalion.db cannot be read");
  });
});
