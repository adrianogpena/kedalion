import { describe, expect, test } from "bun:test";
import { devArgs } from "../src/dev";
import { main, startMode, type StartDeps } from "../src/start";

function deps() {
  const calls: Array<{ how: string; bun: string; args: string[] }> = [];
  const d: StartDeps = {
    bun: "bun",
    entry: "app/server/main.ts",
    runForeground(bun, args) {
      calls.push({ how: "foreground", bun, args });
      return 7;
    },
    runDetached(bun, args) {
      calls.push({ how: "detached", bun, args });
    },
  };
  return { d, calls };
}

describe("start", () => {
  test("no flags starts detached and exits 0", () => {
    const { d, calls } = deps();
    expect(main([], d)).toBe(0);
    expect(calls).toEqual([{ how: "detached", bun: "bun", args: ["app/server/main.ts"] }]);
  });

  test("the console flags run in the same console and pass the exit code", () => {
    for (const flag of ["--foreground", "--smoke", "--no-open", "--dev", "--help"]) {
      const { d, calls } = deps();
      expect(startMode([flag])).toBe("foreground");
      expect(main(["--port", "27699", flag], d)).toBe(7);
      expect(calls[0]).toEqual({ how: "foreground", bun: "bun", args: ["app/server/main.ts", "--port", "27699", flag] });
    }
  });

  test("a link or a port alone stays detached", () => {
    expect(startMode(["--open-url", "kedalion://focus"])).toBe("detached");
    expect(startMode(["--port", "27699"])).toBe("detached");
  });
});

describe("dev", () => {
  test("watch with --dev and --no-open once", () => {
    expect(devArgs("m.ts", [])).toEqual(["--watch", "m.ts", "--dev", "--no-open"]);
    expect(devArgs("m.ts", ["--dev", "--port", "27699"])).toEqual(["--watch", "m.ts", "--no-open", "--dev", "--port", "27699"]);
  });
});
