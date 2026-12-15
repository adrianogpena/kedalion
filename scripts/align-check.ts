// `bun scripts/align-check.ts`: alignment check of every view in headless Edge/Chrome over the DevTools protocol.
// Starts its own dev server (temp KEDALION_HOME, own port). Measures buttons, tabs, chips, badges and inputs:
// vertical centering in their row (ROW-V, SIB-V), content centered in the control (INNER-V, INNER-H), icon on the
// text's middle line (ICON-TEXT), shared baseline (BASELINE), same edge down a list (COLUMN). The measuring code is
// scripts/align/probe.js; accepted findings are in scripts/align/ignore.ts. Exit code 1 when findings remain.
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { findCdpBrowser } from "../packages/platform/src/browser-launch";
import { killTree, waitForUrl } from "../packages/platform/src/process";
import { type Finding, isIgnored } from "./align/ignore";
import { THEMES, VIEWS, devtools, hashFor, launchCode, pick, until } from "./screenshot";

/** Menus opened per view before scanning; labels are matched with "starts with" on aria-label, title or text. Only non-destructive controls. */
export const STATES: Record<string, string[]> = {
  agents: ["Filter", "Sessions menu"],
  browser: ["More"],
  explorer: ["Tab actions", "Change encoding", "Change line endings"],
  dashboard: ["Layout menu", "Add panel", "Connections"],
};

const USAGE = `Usage: bun scripts/align-check.ts [--views all|<a,b>] [--themes all|<a,b>] [--seed <dir>] [--size 1280x820]
       [--wait <ms>] [--no-states] [--no-settings] [--report-only] [--json] [--no-build] [--port <n>]

  --views <list>      ${VIEWS.join(", ")} (default all)
  --themes <list>     ${THEMES.join(", ")} (default all)
  --seed <dir>        folder copied into the temp KEDALION_HOME first, so lists and panels have content
  --no-states         skip opening the menus listed in STATES
  --no-settings       skip walking the Settings pages
  --report-only       exit 0 even with findings
  --json              print the findings as JSON
  --no-build          reuse the last web build instead of running build:web
  --port <n>          dev server port (default 7798)`;

if (import.meta.main) await main();

type Hit = Finding & { where: string; themes: string[] };

async function main(): Promise<void> {
  const { values: args } = parseArgs({
    options: {
      views: { type: "string", default: "all" },
      themes: { type: "string", default: "all" },
      seed: { type: "string" },
      size: { type: "string", default: "1280x820" },
      wait: { type: "string", default: "1200" },
      "no-states": { type: "boolean", default: false },
      "no-settings": { type: "boolean", default: false },
      "report-only": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "no-build": { type: "boolean", default: false },
      port: { type: "string", default: "7798" },
      help: { type: "boolean", default: false },
    },
  });
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const port = Number(args.port);
  const size = /^(\d+)x(\d+)$/.exec(args.size);
  const wait = Number(args.wait);
  let views: string[];
  let themes: string[];
  try {
    views = pick(args.views, VIEWS, "views");
    themes = pick(args.themes, THEMES, "themes");
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !size || !(wait >= 0)) {
    console.error(USAGE);
    process.exit(1);
  }
  const [width, height] = [Number(size[1]), Number(size[2])];
  const root = join(import.meta.dir, "..");
  const appUrl = `http://127.0.0.1:${port}`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const stop = (proc: Bun.Subprocess | undefined) => {
    if (proc && proc.exitCode === null) killTree(proc.pid);
  };
  const probe = await readFile(join(import.meta.dir, "align", "probe.js"), "utf8");

  const temp = await mkdtemp(join(tmpdir(), "kedalion-align-"));
  let server: Bun.Subprocess | undefined;
  let browserProc: Bun.Subprocess | undefined;
  let cdp: Awaited<ReturnType<typeof devtools>> | undefined;
  let failed = false;
  const hits = new Map<string, Hit>();
  let scans = 0;
  const noted = new Set<string>();
  try {
    if (!args["no-build"]) {
      const build = Bun.spawnSync(["bun", "run", "build:web"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
      if (build.exitCode !== 0) throw new Error("build:web failed");
    }
    const home = join(temp, "home");
    if (args.seed) await cp(resolve(args.seed), home, { recursive: true, preserveTimestamps: true });
    await mkdir(home, { recursive: true });
    for (const dir of ["Local", "Roaming"]) await mkdir(join(temp, "profile", "AppData", dir), { recursive: true });

    const proc = Bun.spawn(["bun", "app/server/main.ts", "--dev", "--no-open", "--port", String(port)], {
      cwd: root,
      env: { ...process.env, KEDALION_HOME: home, USERPROFILE: join(temp, "profile"), HOME: join(temp, "profile") },
      stdio: ["ignore", "pipe", "inherit"],
    });
    server = proc;
    if (!(await waitForUrl(`${appUrl}/`, 30_000))) {
      if (proc.exitCode !== null) throw new Error(`The server exited with code ${proc.exitCode} (port ${port} in use?)`);
      throw new Error("Timed out waiting for the server");
    }
    const code = await launchCode(proc.stdout);

    const browser = findCdpBrowser(undefined);
    if (!browser) throw new Error("No Edge or Chrome found");
    const profile = join(temp, "edge");
    browserProc = Bun.spawn(
      [...browser.argvBase, "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--window-size=${width},${height}`,
        "--no-first-run", "--no-default-browser-check", "about:blank"],
      { stdio: ["ignore", "ignore", "ignore"] },
    );
    const devPort = await until("DevToolsActivePort", 30_000, sleep, async () => {
      const file = join(profile, "DevToolsActivePort");
      return existsSync(file) ? Number((await readFile(file, "utf8")).split("\n")[0]) || undefined : undefined;
    });
    const wsUrl = await until("the page target", 10_000, sleep, async () => {
      const targets = (await fetch(`http://127.0.0.1:${devPort}/json/list`).then((r) => r.json(), () => [])) as { type: string; webSocketDebuggerUrl: string }[];
      return targets.find((t) => t.type === "page")?.webSocketDebuggerUrl;
    });
    cdp = await devtools(wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const run = async <T>(expression: string): Promise<T> => {
      const r = await cdp!.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value as T;
    };
    const record = async (where: string, theme: string): Promise<void> => {
      scans++;
      const found = await run<Finding[]>("__kedalionAlign.scan()");
      for (const f of found) {
        if (isIgnored(f)) continue;
        const key = `${where}|${f.kind}|${f.sel}|${f.ctx}|${f.x},${f.y}`;
        const hit = hits.get(key);
        if (hit) hit.themes.push(theme);
        else hits.set(key, { ...f, where, themes: [theme] });
      }
    };

    const loaded = cdp.once("Page.loadEventFired", 30_000);
    await cdp.send("Page.navigate", { url: `${appUrl}/?c=${code}${hashFor(views[0]!)}` });
    await loaded;
    await run(probe);
    for (const view of views) {
      // The views are one single-page app: switching the hash keeps the session and avoids a reload with a menu still open.
      await run("__kedalionAlign.closeOverlays()");
      await run(`location.hash = ${JSON.stringify(hashFor(view))}`);
      await sleep(wait);
      for (const theme of themes) {
        await run(`document.documentElement.setAttribute("data-theme", ${JSON.stringify(theme)})`);
        await sleep(Math.min(wait, 400));
        await record(view, theme);
        if (!args["no-states"]) {
          for (const label of STATES[view] ?? []) {
            if (!(await run<boolean>(`__kedalionAlign.click(${JSON.stringify(label)})`))) {
              if (!noted.has(`${view}/${label}`)) console.error(`note: ${view}: no control "${label}" (not on screen, or STATES is out of date)`);
              noted.add(`${view}/${label}`);
              continue;
            }
            await sleep(400);
            await record(`${view} > ${label}`, theme);
            await run("__kedalionAlign.closeOverlays()");
            await sleep(200);
          }
        }
        if (view === "settings" && !args["no-settings"]) {
          for (const page of await run<string[]>("__kedalionAlign.settingsPages()")) {
            await run(`__kedalionAlign.openSettingsPage(${JSON.stringify(page)})`);
            await sleep(400);
            await record(`settings > ${page}`, theme);
          }
        }
      }
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    failed = true;
  } finally {
    cdp?.close();
    stop(browserProc);
    stop(server);
    await Promise.all([browserProc?.exited, server?.exited]);
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
  if (failed) process.exit(1);

  const list = [...hits.values()];
  if (args.json) console.log(JSON.stringify(list, null, 2));
  else {
    for (const h of list) {
      const t = h.themes.length === themes.length ? "all themes" : h.themes.join(",");
      console.log(`${h.where} [${t}]  ${h.kind}  ${h.off > 0 ? "+" : ""}${h.off}px  ${h.sel}  ${h.ctx}  @${h.x},${h.y}`);
    }
    console.log(`${list.length} finding(s) in ${scans} scans.`);
  }
  process.exit(list.length && !args["report-only"] ? 1 : 0);
}
