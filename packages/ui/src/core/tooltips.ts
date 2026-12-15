/**
 * Every icon-only control (a button, tab, menu item or role=button with no visible text) shows a tooltip. The label
 * is its `aria-label`; this copies it to `title` (and keeps it in sync when it changes), so a new button needs
 * nothing more than an accessible name. A control with neither `aria-label` nor `title` cannot get one:
 * `unnamedIconControls` lists them and `mountLabelTooltips` reports each once as a console error.
 */
const CONTROLS = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

const hasText = (el: Element): boolean => (el.textContent ?? "").trim() !== "";

/** Copies the `aria-label` of icon-only controls under `root` (and `root` itself) to a missing or stale `title`. */
export function labelTooltips(root: ParentNode): void {
  for (const el of controls(root)) {
    const label = el.getAttribute("aria-label");
    if (!label || hasText(el)) continue;
    if (el.getAttribute("title") !== label) el.setAttribute("title", label);
  }
}

/** Icon-only controls under `root` that have neither `aria-label` nor `title`: they can show no tooltip. */
export function unnamedIconControls(root: ParentNode): Element[] {
  return controls(root).filter((el) => !hasText(el) && !el.getAttribute("aria-label") && !el.getAttribute("title"));
}

function controls(root: ParentNode): Element[] {
  const list = [...root.querySelectorAll(CONTROLS)];
  if ("matches" in root && (root as Element).matches(CONTROLS)) list.unshift(root as Element);
  return list;
}

function describe(el: Element): string {
  const path: string[] = [];
  for (let n: Element | null = el; n && path.length < 4 && n !== n.ownerDocument.body; n = n.parentElement) {
    path.unshift(n.tagName.toLowerCase() + (typeof n.className === "string" && n.className ? "." + n.className.trim().split(/\s+/).join(".") : ""));
  }
  return path.join(" > ");
}

/** Keeps `labelTooltips` applied to everything under `root`, now and as it changes. Returns a stop function. */
export function mountLabelTooltips(root: HTMLElement): () => void {
  const reported = new WeakSet<Element>();
  const run = (scope: ParentNode): void => {
    labelTooltips(scope);
    for (const el of unnamedIconControls(scope)) {
      if (reported.has(el)) continue;
      reported.add(el);
      // a control may get its text or label a moment after it is created
      setTimeout(() => {
        if (el.isConnected && unnamedIconControls(el).includes(el)) console.error(`tooltip: icon-only control has no aria-label or title: ${describe(el)}`);
      }, 1000);
    }
  };
  let queued = false;
  const pending = new Set<Element>();
  const flush = (): void => {
    queued = false;
    const scopes = [...pending].filter((n) => n.isConnected);
    pending.clear();
    for (const n of scopes) run(n);
  };
  const obs = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") pending.add(r.target as Element);
      else for (const n of r.addedNodes) if (n instanceof Element) pending.add(n);
    }
    if (!queued) {
      queued = true;
      queueMicrotask(flush);
    }
  });
  run(root);
  obs.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-label"] });
  return () => obs.disconnect();
}
