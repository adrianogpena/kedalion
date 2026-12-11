// g6: core notifications go to the platform notifier. The core notifier already logs and mutes Agents toasts under
// `agents.doNotDisturb` (no other view is muted), so the platform notifier here never mutes.
import type { ToastInput } from "@kedalion/core/ports";
import { createNotifier as createPlatformNotifier, type Notifier as PlatformNotifier } from "@kedalion/platform/notifier";

export const TOAST_URL_MAX = 2048;

export interface DesktopToasts {
  notify(view: string, toast: ToastInput): void;
  close(): Promise<unknown>;
}

export function createDesktopToasts(notifier?: Pick<PlatformNotifier, "notify" | "close">): DesktopToasts {
  let platform = notifier;
  const get = () => (platform ??= createPlatformNotifier({ doNotDisturb: () => false }));
  return {
    notify(view, toast) {
      const { url, ...rest } = toast;
      const keep = url !== undefined && url.length <= TOAST_URL_MAX;
      get().notify(view, { ...rest, ...(keep ? { url } : {}), force: true });
    },
    close: () => (platform ? platform.close() : Promise.resolve()),
  };
}
