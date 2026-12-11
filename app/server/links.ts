// g6: applies `kedalion://` links that make sense without UI (app.md L280-291, L272). Navigation is published on the
// `navigate` topic as `{window, verb, ...}`; the page of that window moves (pages are P4).
import type { Link } from "@kedalion/core";
import type { AppWindows } from "./types";

export const NAVIGATE_TOPIC = "navigate";

export interface LinkRouterDeps {
  windows: Pick<AppWindows, "list" | "popOut" | "focusMain">;
  publish(topic: string, data: unknown): void;
  /** Opens an http(s) URL in the OS browser (`link.openExternal`). */
  openExternal?(url: string): void | Promise<void>;
  log?: { warn(message: string): void };
}

export interface NavigateMessage {
  /** `main` or the pop-out view id. */
  window: string;
  verb: "view" | "explorer" | "session" | "browser";
  /** View id, path, session id or URL, per verb. */
  value: string;
}

const isHttp = (url: string): boolean => {
  try {
    const p = new URL(url).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
};

export function createLinkRouter(deps: LinkRouterDeps): (link: Link | undefined) => Promise<void> {
  /** Brings the window showing `view` forward; the main window when the view is not popped out. */
  async function reveal(view: string): Promise<string> {
    if (deps.windows.list().some((w) => w.view === view)) {
      await deps.windows.popOut(view);
      return view;
    }
    deps.windows.focusMain();
    return "main";
  }

  const navigate = async (view: string, verb: NavigateMessage["verb"], value: string) => {
    const window = await reveal(view);
    const message: NavigateMessage = { window, verb, value };
    deps.publish(NAVIGATE_TOPIC, message);
  };

  return async (link) => {
    if (link === undefined || link.verb === "focus") {
      deps.windows.focusMain();
      return;
    }
    switch (link.verb) {
      case "view":
        return navigate(link.id, "view", link.id);
      case "explorer":
        return navigate("explorer", "explorer", link.path);
      case "session":
        return navigate("agents", "session", link.id);
      case "browser":
        if (!isHttp(link.url)) {
          deps.log?.warn("link ignored: browser url is not http(s)");
          return;
        }
        if (link.external) {
          if (deps.openExternal) await deps.openExternal(link.url);
          else deps.log?.warn("link ignored: no external opener");
          return;
        }
        return navigate("browser", "browser", link.url);
    }
  };
}
