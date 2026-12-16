const FLAT = new Set(["#i-dashboard-eye", "#i-agents-pawns", "#i-explorer-folder", "#i-browser-window"]);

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
