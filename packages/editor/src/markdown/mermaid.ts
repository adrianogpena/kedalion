export type MermaidResult = { svg: string } | { error: string };
type Mermaid = typeof import("mermaid").default;

let loading: Promise<Mermaid> | null = null;
let initializedDark: boolean | null = null;
let seq = 0;
/** Results by theme and source, so redrawing an unchanged block does not flash. */
const rendered = new Map<string, MermaidResult>();

/** Paper is the only light Nocturne theme. */
export const isDarkTheme = (): boolean => typeof document !== "undefined" && document.documentElement.dataset.theme !== "paper";

export const mermaidCacheKey = (source: string, dark: boolean): string => `${dark ? "dark" : "light"}:${source}`;

export const mermaidCacheSize = (): number => rendered.size;

/** Renders one diagram; Mermaid is loaded on first use, from the app's own bundle. */
export async function renderMermaid(source: string, dark: boolean): Promise<MermaidResult> {
  const key = mermaidCacheKey(source, dark);
  const hit = rendered.get(key);
  if (hit) return hit;
  loading ??= import("mermaid").then((m) => m.default);
  const mermaid = await loading;
  if (initializedDark !== dark) {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });
    initializedDark = dark;
  }
  const id = `md-mermaid-${++seq}`;
  let result: MermaidResult;
  try {
    result = { svg: (await mermaid.render(id, source)).svg };
  } catch (err) {
    result = { error: err instanceof Error ? err.message : String(err) };
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
  if (rendered.size > 200) rendered.clear();
  rendered.set(key, result);
  return result;
}
