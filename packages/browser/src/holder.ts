// Skeleton (shared): the BrowserService of the running module. g17's module start sets it; tests set a fake.
// The service starts the browser lazily (`ready()`); before the module started, tools get `browser_unavailable`.
import { AppError } from "@kedalion/contract";
import type { BrowserService } from "./types";

let current: BrowserService | undefined;

export const setBrowserService = (s: BrowserService | undefined): void => {
  current = s;
};

export const getBrowserService = (): BrowserService => {
  if (!current) throw new AppError("internal", "browser_unavailable", "The browser is not running");
  return current;
};
