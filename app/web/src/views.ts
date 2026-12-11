import { registerView } from "../../../packages/ui/src/core/registry";
import { appStrings } from "./strings";

type Placeholder = "dashboard" | "explorer" | "agents" | "browser";

/** Rail order and icons of the mock; the icon is the Nocturne symbol name without `i-`. */
const ORDER: { id: Placeholder; icon: string }[] = [
  { id: "dashboard", icon: "dashboard-eye" },
  { id: "agents", icon: "agents-pawns" },
  { id: "explorer", icon: "explorer-folder" },
  { id: "browser", icon: "globe" },
];

function mountPlaceholder(el: HTMLElement, id: Placeholder): () => void {
  const page = document.createElement("div");
  page.className = "app-placeholder";
  const top = document.createElement("header");
  top.className = "nc-top";
  const end = document.createElement("div");
  end.className = "nc-top-end";
  top.append(end);
  const empty = document.createElement("div");
  empty.className = "nc-empty";
  const text = document.createElement("p");
  text.textContent = appStrings[id].empty;
  empty.append(text);
  page.append(top, empty);
  el.append(page);
  return () => page.remove();
}

/** Registers the four placeholder views; P4b and P4c replace them with the real ones. */
export function registerPlaceholderViews(): () => void {
  const offs = ORDER.map(({ id, icon }) =>
    registerView({ id, title: appStrings[id].title, icon, mount: (el) => mountPlaceholder(el, id) }),
  );
  return () => {
    for (const off of offs) off();
  };
}

const FLAT = new Set(["#i-dashboard-eye", "#i-agents-pawns", "#i-explorer-folder"]);

/** The two-tone rail symbols paint themselves and need `data-flat` on the icon; the shell does not set it. */
export function flattenRailIcons(root: HTMLElement): () => void {
  const apply = (): void => {
    for (const svg of root.querySelectorAll<SVGElement>(".nc-rail svg.nc-icon")) {
      const href = svg.querySelector("use")?.getAttribute("href") ?? "";
      if (FLAT.has(href) && !svg.hasAttribute("data-flat")) svg.setAttribute("data-flat", "");
    }
  };
  apply();
  const mo = new MutationObserver(apply);
  mo.observe(root, { childList: true, subtree: true });
  return () => mo.disconnect();
}
