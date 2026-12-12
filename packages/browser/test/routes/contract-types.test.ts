import { expect, test } from "bun:test";
import type { ConsoleEntry, Emulation, InterceptRule, NetworkEntry } from "@kedalion/cdp";
import type { BrowserConsoleEntry, BrowserEmulation, BrowserNetworkEntry, BrowserRule, BrowserStatus } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import type { BrowserStatus as ServerStatus, TabRecord } from "../../src/types";

const assignable = <T>(_value: T): void => {};

test("server types are assignable to the contract types", () => {
  const tab = {} as TabRecord;
  assignable<BrowserTabInfo>(tab);
  assignable<BrowserStatus>({} as ServerStatus);
  assignable<BrowserConsoleEntry>({} as ConsoleEntry);
  assignable<BrowserNetworkEntry>({} as NetworkEntry);
  assignable<BrowserEmulation>({} as Emulation);
  assignable<BrowserRule>({} as InterceptRule);
  expect(true).toBe(true);
});
