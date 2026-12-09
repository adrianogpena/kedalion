export const LINK_SCHEME = "kedalion";
export const LINK_MAX = 2048;
export const VIEW_IDS = ["dashboard", "agents", "explorer", "browser", "settings"] as const;
export type ViewId = (typeof VIEW_IDS)[number];

export type Link =
  | { verb: "explorer"; path: string }
  | { verb: "session"; id: string }
  | { verb: "browser"; url: string; external: boolean }
  | { verb: "view"; id: ViewId }
  | { verb: "focus" };

/**
 * Parses a `kedalion://` link. Scheme and verb are case-insensitive; `verb/?` is accepted as `verb?`
 * (Windows rewrites a link before the app sees it). An unknown verb or bad arguments return
 * undefined and are logged. Links only navigate.
 */
export function parseLink(uri: string, log?: (message: string) => void): Link | undefined {
  const reject = (why: string) => {
    log?.(`link ignored: ${why}`);
    return undefined;
  };
  if (uri.length > LINK_MAX) return reject(`longer than ${LINK_MAX} characters`);
  const prefix = `${LINK_SCHEME}://`;
  if (uri.slice(0, prefix.length).toLowerCase() !== prefix) return reject("not a kedalion link");
  let rest = uri.slice(prefix.length);
  const hash = rest.indexOf("#");
  if (hash >= 0) rest = rest.slice(0, hash);
  const q = rest.indexOf("?");
  const head = q >= 0 ? rest.slice(0, q) : rest;
  const query = q >= 0 ? rest.slice(q + 1) : "";
  const verb = head.replace(/\/+$/, "").toLowerCase();
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(query);
  } catch {
    return reject("bad query");
  }
  const need = (name: string): string | undefined => {
    const v = params.get(name);
    return v === null || v === "" ? undefined : v;
  };
  switch (verb) {
    case "focus":
      return { verb: "focus" };
    case "explorer": {
      const path = need("path");
      return path === undefined ? reject("explorer needs path") : { verb: "explorer", path };
    }
    case "session": {
      const id = need("id");
      return id === undefined ? reject("session needs id") : { verb: "session", id };
    }
    case "browser": {
      const url = need("url");
      return url === undefined ? reject("browser needs url") : { verb: "browser", url, external: params.get("external") === "1" };
    }
    case "view": {
      const id = need("id");
      return id !== undefined && (VIEW_IDS as readonly string[]).includes(id)
        ? { verb: "view", id: id as ViewId }
        : reject("view needs a known id");
    }
    default:
      return reject(`unknown verb "${verb}"`);
  }
}
