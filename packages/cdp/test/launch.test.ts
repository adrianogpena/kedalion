import { expect, test } from "bun:test";
import { CDP_CHANNEL, browserArgs, desktopUserAgent, parsePortFile } from "../src/launch";

test("pipe channel flags", () => {
  expect(CDP_CHANNEL).toBe("pipe");
  const args = browserArgs({ profileDir: "/p", channel: "pipe" });
  expect(args).toEqual([
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--user-data-dir=/p",
    "--disk-cache-size=268435456",
    "--no-startup-window",
    "--disable-session-crashed-bubble",
    "--hide-crash-restore-bubble",
    "--remote-debugging-pipe",
    "--disable-blink-features=AutomationControlled",
    "--window-size=1920,1080",
    "--screen-info={1920x1080}",
  ]);
  expect(args.some((a) => a.startsWith("--remote-allow-origins"))).toBe(false);
});

test("port channel flags and the user agent", () => {
  const args = browserArgs({ profileDir: "/p", channel: "port", userAgent: "UA" });
  expect(args).toContain("--remote-debugging-port=0");
  expect(args).not.toContain("--remote-debugging-pipe");
  expect(args.at(-1)).toBe("--user-agent=UA");
  expect(browserArgs({ profileDir: "/p", channel: "port", userAgent: "UA", hideAutomation: false })).toHaveLength(9);
});

test("desktopUserAgent drops the headless marker", () => {
  expect(desktopUserAgent(157, true, "win32")).toBe(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0",
  );
  expect(desktopUserAgent(157, false, "linux")).not.toContain("Edg/");
  expect(desktopUserAgent(120, false, "darwin")).toContain("Macintosh; Intel Mac OS X 10_15_7");
});

test("parsePortFile reads port and ws path", () => {
  expect(parsePortFile("1234\r\n/devtools/browser/abc\r\n")).toEqual({ port: 1234, wsPath: "/devtools/browser/abc" });
  expect(parsePortFile("1234\n/devtools/browser/abc")).toEqual({ port: 1234, wsPath: "/devtools/browser/abc" });
});

test("parsePortFile rejects partial or bad content", () => {
  expect(parsePortFile("")).toBeNull();
  expect(parsePortFile("1234\n")).toBeNull();
  expect(parsePortFile("abc\n/x")).toBeNull();
  expect(parsePortFile("0\n/x")).toBeNull();
});
