import { expect, test } from "bun:test";
import { relaunchArgv } from "../server/restart";

test("a script run keeps its entry and flags and waits for the pid", () => {
  expect(relaunchArgv("bun.exe", ["bun.exe", "main.ts", "--dev", "--restore-wait", "1", "--open-url", "kedalion://x"], 42)).toEqual([
    "bun.exe",
    "main.ts",
    "--dev",
    "--restore-wait",
    "42",
  ]);
});

test("a compiled exe drops the virtual entry", () => {
  expect(relaunchArgv("k.exe", ["bun", "B:/~BUN/root/k.exe", "--port", "5000"], 7)).toEqual(["k.exe", "--port", "5000", "--restore-wait", "7"]);
});
