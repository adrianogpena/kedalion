import { AppError } from "@kedalion/contract";
import { approvalKey } from "@kedalion/core";
import { type BrowserDeps, findCdpBrowser } from "@kedalion/platform/browser-launch";

/** Executable from the setting (approved) or Edge/Chrome; throws browser_unavailable "No Edge or Chrome browser found". */
export function resolveExecutable(
  setting: string,
  isApproved: (key: string) => boolean,
  deps: Omit<BrowserDeps, "approved"> = {},
): { exe: string; argvBase: string[] } {
  const found = findCdpBrowser(setting, { ...deps, approved: (exe) => isApproved(approvalKey.browserExecutable(exe)) });
  if (!found) throw new AppError("internal", "browser_unavailable", "No Edge or Chrome browser found");
  return found;
}

/** 3 deaths within 60 s -> `giveUp` true. */
export function createDeathCounter(now: () => number): { died(): { giveUp: boolean }; reset(): void } {
  let times: number[] = [];
  return {
    died() {
      const t = now();
      times = times.filter((x) => t - x < 60_000);
      times.push(t);
      return { giveUp: times.length >= 3 };
    },
    reset() {
      times = [];
    },
  };
}
