// `bun scripts/screenshot.ts`: screenshots of every view in all four Nocturne themes, in headless Edge/Chrome
// over the DevTools protocol. Starts its own dev server (temp KEDALION_HOME, own port), so the user's ~/.kedalion
// stays untouched. Never run without the user's OK in that session. Flags: see USAGE.
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { findCdpBrowser } from "../packages/platform/src/browser-launch";
import { killTree, waitForUrl } from "../packages/platform/src/process";

export const VIEWS = ["dashboard", "agents", "explorer", "browser", "settings"] as const;
export const THEMES = ["ink", "dusk", "slate", "paper"] as const;

/** Hash of a view; Settings pages are `settings/<page>`. */
export const hashFor = (view: string): string => `#/${view}`;

/** Splits a comma list and checks each entry against the allowed values (`settings/<page>` is allowed). */
export function pick(list: string, allowed: readonly string[], what: string, extra?: RegExp): string[] {
  const items = list === "all" ? [...allowed] : list.split(",").map((s) => s.trim()).filter(Boolean);
  for (const item of items) {
    if (!allowed.includes(item) && !extra?.test(item)) throw new Error(`--${what}: unknown value "${item}" (allowed: ${allowed.join(", ")})`);
  }
  if (!items.length) throw new Error(`--${what}: empty list`);
  return items;
}

/** `<view>-<theme>.png`, with `/` in a settings page turned into `-`. */
export function fileName(view: string, theme: string): string {
  return `${view.replace(/\//g, "-")}-${theme}.png`;
}

const USAGE = `Usage: bun scripts/screenshot.ts --out <folder> [--views all|<a,b>] [--themes all|<a,b>] [--seed <dir>]
       [--size 1280x820] [--wait <ms>] [--eval '<js>'] [--no-build] [--port <n>]

  --out <folder>      where the PNGs go, one per view and theme: <view>-<theme>.png
  --views <list>      ${VIEWS.join(", ")} (default all); settings/<page> shoots one Settings page
  --themes <list>     ${THEMES.join(", ")} (default all)
  --seed <dir>        folder copied into the temp KEDALION_HOME (file times kept) before the server starts
  --profile <dir>     folder copied into the temp user profile (.claude transcripts for the Agents view)
  --sql <file>        statements, one per line, run on the temp kedalion.db before --prep (rows the UI cannot create)
  --prep <js>         run once after the first load, then the page reloads; \`rpc(id, body)\` posts to /api/<id>
  --size WxH          viewport size (default 1280x820)
  --wait <ms>         wait after the load event and after each theme switch (default 1500)
  --eval <js>         run in the page after loading, before each capture (awaited), then 500 ms more
  --no-build          reuse the last web build instead of running build:web
  --port <n>          dev server port (default 7799); use different ports to run several at once
  --help              this text`;

if (import.meta.main) await main();

async function main(): Promise<void> {
  const { values: args } = parseArgs({
    options: {
      out: { type: "string" },
      views: { type: "string", default: "all" },
      themes: { type: "string", default: "all" },
      seed: { type: "string" },
      profile: { type: "string" },
      prep: { type: "string" },
      sql: { type: "string" },
      eval: { type: "string" },
      size: { type: "string", default: "1280x820" },
      wait: { type: "string", default: "1500" },
      "no-build": { type: "boolean", default: false },
      port: { type: "string", default: "7799" },
      help: { type: "boolean", default: false },
    },
  });
  if (args.help || !args.out) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 1);
  }
  const port = Number(args.port);
  const size = /^(\d+)x(\d+)$/.exec(args.size);
  const wait = Number(args.wait);
  let views: string[];
  let themes: string[];
  try {
    views = pick(args.views, VIEWS, "views", /^settings\/[\w.-]+$/);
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
  const outDir = resolve(args.out);
  const appUrl = `http://127.0.0.1:${port}`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const stop = (proc: Bun.Subprocess | undefined) => {
    if (proc && proc.exitCode === null) killTree(proc.pid);
  };

  const temp = await mkdtemp(join(tmpdir(), "kedalion-shot-"));
  let server: Bun.Subprocess | undefined;
  let browserProc: Bun.Subprocess | undefined;
  let cdp: Awaited<ReturnType<typeof devtools>> | undefined;
  let failed = false;
  try {
    if (!args["no-build"]) {
      const build = Bun.spawnSync(["bun", "run", "build:web"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
      if (build.exitCode !== 0) throw new Error("build:web failed");
    }
    const home = join(temp, "home");
    if (args.seed) await cp(resolve(args.seed), home, { recursive: true, preserveTimestamps: true });
    await mkdir(home, { recursive: true });
    if (args.profile) await cp(resolve(args.profile), join(temp, "profile"), { recursive: true, preserveTimestamps: true });
    // Windows resolves the AppData folders under USERPROFILE; children of the server write there.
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
    await mkdir(outDir, { recursive: true });

    let first = true;
    for (const view of views) {
      // The first navigation carries the one-time launch code; it sets the session cookie for the rest.
      if (first) {
        const loaded = cdp.once("Page.loadEventFired", 30_000);
        await cdp.send("Page.navigate", { url: `${appUrl}/?c=${code}${hashFor(view)}` });
        await loaded;
        if (args.sql) {
          const { Database } = await import("bun:sqlite");
          const db = new Database(join(home, "kedalion.db"));
          for (const line of (await readFile(resolve(args.sql), "utf8")).split(/\r?\n/)) if (line.trim()) db.run(line);
          db.close();
        }
        if (args.prep) {
          await sleep(1500);
          const rpc = `const rpc=async(id,body)=>{const r=await fetch("/api/"+id,{method:"POST",headers:{"content-type":"application/json","x-kedalion-token":sessionStorage.getItem("kedalion.token")},body:JSON.stringify(body??{})});if(!r.ok)throw new Error(id+" "+r.status+" "+await r.text());return r.json()};`;
          await evaluate(cdp, `(async()=>{${rpc}${args.prep}})()`);
        }
        if (args.prep || args.sql) {
          const again = cdp.once("Page.loadEventFired", 30_000);
          await cdp.send("Page.reload");
          await again;
        }
      } else {
        await evaluate(cdp, `location.hash=${JSON.stringify(hashFor(view))}`);
      }
      first = false;
      await sleep(wait);
      for (const theme of themes) {
        await evaluate(cdp, `document.documentElement.setAttribute("data-theme", ${JSON.stringify(theme)})`);
        await sleep(Math.min(wait, 500));
        if (args.eval) {
          await evaluate(cdp, args.eval);
          await sleep(500);
        }
        const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
        const file = join(outDir, fileName(view, theme));
        await writeFile(file, Buffer.from(shot.data, "base64"));
        console.log(file);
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
  process.exit(failed ? 1 : 0);
}

async function evaluate(cdp: Awaited<ReturnType<typeof devtools>>, expression: string): Promise<void> {
  const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
}

/** Reads the server's output until the startup line with the launch URL (`?c=<code>`). */
export async function launchCode(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stdout) {
    text += decoder.decode(chunk, { stream: true });
    const m = /[?&]c=([0-9a-f]+)/.exec(text);
    if (m) return m[1]!;
  }
  throw new Error("The server printed no launch URL");
}

export async function until<T>(what: string, ms: number, sleep: (ms: number) => Promise<unknown>, probe: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await probe();
    if (value !== undefined) return value;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Minimal DevTools protocol client: commands and one-shot event waits. */
export async function devtools(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((ok, fail) => {
    ws.onopen = () => ok();
    ws.onerror = () => fail(new Error(`Cannot connect to ${wsUrl}`));
  });
  let nextId = 1;
  const pending = new Map<number, { ok: (r: any) => void; fail: (e: Error) => void }>();
  const waiters = new Map<string, () => void>();
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.fail(new Error(`${msg.error.message} (${msg.error.code})`));
      else p?.ok(msg.result);
    } else {
      waiters.get(msg.method)?.();
      waiters.delete(msg.method);
    }
  };
  return {
    send(method: string, params: object = {}): Promise<any> {
      const id = nextId++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((ok, fail) => pending.set(id, { ok, fail }));
    },
    once(method: string, timeoutMs: number): Promise<void> {
      return new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(new Error(`Timed out waiting for ${method}`)), timeoutMs);
        waiters.set(method, () => (clearTimeout(timer), ok()));
      });
    },
    close: () => ws.close(),
  };
}
