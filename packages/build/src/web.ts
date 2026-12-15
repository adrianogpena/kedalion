import { watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BunPlugin } from "bun";

/** Source folders whose change rebuilds the web bundle in `bun run dev`. */
export const WEB_SOURCES = ["app/web", "packages/ui/src", "packages/editor/src", "packages/xterm/src", "packages/nocturne/src", "packages/view-dashboard/src", "packages/view-agents/src", "packages/view-browser/src", "packages/view-explorer/src", "packages/strings/src", "packages/contract/src"];

/** Written into `dist` after each watched rebuild; the dev page polls it and reloads when it changes. */
export const RELOAD_FILE = "reload.txt";

export interface WebBuildResult {
  ok: boolean;
  messages: string[];
}

/**
 * `@xterm/addon-ligatures` ships the Node build of `lru-cache`, which calls `node:diagnostics_channel` while
 * the module loads; Bun's browser stub has no functions, so the page stayed blank.
 */
const diagnosticsStub: BunPlugin = {
  name: "diagnostics-channel-stub",
  setup(build) {
    build.onResolve({ filter: /^node:diagnostics_channel$/ }, () => ({ path: "diagnostics_channel", namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "const off = () => ({ hasSubscribers: false }); export const channel = off; export const tracingChannel = off;",
      loader: "js",
    }));
  },
};

/** Bundles `app/web/index.html` and everything it imports, code-split, into `app/web/dist`. */
export async function buildWeb(root: string): Promise<WebBuildResult> {
  const result = await Bun.build({
    entrypoints: [join(root, "app", "web", "index.html")],
    outdir: join(root, "app", "web", "dist"),
    splitting: true,
    target: "browser",
    plugins: [diagnosticsStub],
    format: "esm",
    minify: false,
    naming: { entry: "[name].[ext]", chunk: "assets/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
  });
  return { ok: result.success, messages: result.logs.map((l) => String(l)) };
}

/** `bun run build:web`-style entry: builds once, prints errors, returns the exit code. */
export async function buildWebCli(root: string, log: (line: string) => void = console.error): Promise<number> {
  const r = await buildWeb(root);
  for (const m of r.messages) log(m);
  if (!r.ok) log("Web build failed.");
  return r.ok ? 0 : 1;
}

/** Rebuilds after a change under `WEB_SOURCES` (debounced). Returns a stop function. */
export function watchWeb(root: string, log: (line: string) => void = console.error): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  const run = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      if ((await buildWebCli(root, log)) === 0) writeFileSync(join(root, "app", "web", "dist", RELOAD_FILE), String(performance.timeOrigin + performance.now()));
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      schedule();
    }
  };
  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), 150);
  };
  const watchers = WEB_SOURCES.flatMap((d) => {
    try {
      return [watch(join(root, d), { recursive: true }, (_e, name) => {
        if (!name || /(^|[\\/])(dist|node_modules)([\\/]|$)/.test(name)) return;
        schedule();
      })];
    } catch {
      return [];
    }
  });
  return () => {
    if (timer) clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}

if (import.meta.main) process.exit(await buildWebCli(join(import.meta.dir, "..", "..", "..")));
