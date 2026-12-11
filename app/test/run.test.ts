import { describe, expect, test } from "bun:test";
import { STEP_NAMES } from "@kedalion/core";
import { diffSteps, expectedSteps, HELP, parseArgs } from "../server/run";

describe("parseArgs", () => {
  test("no arguments", () => {
    expect(parseArgs([])).toEqual({ flags: {} });
  });

  test("every flag", () => {
    const r = parseArgs(["--foreground", "--no-open", "--dev", "--smoke", "--register", "--port", "27699", "--restore-wait", "42", "--usage-from", "C:/x"]);
    expect(r).toEqual({
      flags: { foreground: true, noOpen: true, dev: true, smoke: true, register: true, port: 27699, restoreWait: 42, usageFrom: "C:/x" },
    });
  });

  test("--port=n and the range", () => {
    expect(parseArgs(["--port=1024"]).flags.port).toBe(1024);
    expect(parseArgs(["--port=65535"]).flags.port).toBe(65535);
    for (const bad of ["--port=80", "--port=65536", "--port=abc", "--port=0", "--port=12.5"]) {
      expect(parseArgs([bad]).error).toBe("--port wants a port number from 1024 to 65535.");
    }
    expect(parseArgs(["--port"]).error).toBe("--port wants a port number from 1024 to 65535.");
  });

  test("--help and -h", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
    expect(parseArgs(["-h"]).help).toBe(true);
    expect(HELP).toContain("--smoke");
  });

  test("--open-url ignores every other flag", () => {
    expect(parseArgs(["--port", "nope", "--open-url", 'kedalion://view?x="--dev"', "--dev"])).toEqual({ flags: { openUrl: 'kedalion://view?x="--dev"' } });
    expect(parseArgs(["--open-url=kedalion://focus"]).flags).toEqual({ openUrl: "kedalion://focus" });
    expect(parseArgs(["--open-url"]).error).toBe("--open-url wants a link.");
  });

  test("unknown option and --usage-from without --dev", () => {
    expect(parseArgs(["--nope"]).error).toBe("Unknown option --nope. Run with --help.");
    expect(parseArgs(["--usage-from", "C:/x"]).error).toBe("--usage-from works only with --dev.");
  });
});

describe("smoke step assertion", () => {
  test("expected steps end at window", () => {
    expect(expectedSteps()).toEqual(STEP_NAMES.slice(0, STEP_NAMES.indexOf("window") + 1));
  });

  test("the full list and the conditional steps pass", () => {
    expect(diffSteps(expectedSteps())).toBeUndefined();
    expect(diffSteps([...expectedSteps(), "crashDialog", "restore"])).toBeUndefined();
  });

  test("a missing or extra step is named", () => {
    const withoutMcp = expectedSteps().filter((s) => s !== "mcp");
    expect(diffSteps(withoutMcp)).toContain("missing:  mcp");
    expect(diffSteps([...expectedSteps(), "lock"])).toContain("Start-up steps differ.");
    expect(diffSteps([...expectedSteps()].reverse())).toContain("actual:   window");
  });
});
