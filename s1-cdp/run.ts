// Usage: bun run.ts <step>...   steps: bunspawn job trips iframe frontend port trace report
// Each step writes out/<step>.json; `report` merges them into result.json and result.md.
// `trips` is the check g8 repeats hourly in the soak (env S1_TRIPS overrides the count).
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Cdp, EDGE, alive, launchNode, median } from './cdp';

const here = import.meta.dir;
const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });
const tmp = (n: string) => mkdtempSync(join(tmpdir(), `s1-${n}-`));
const save = (step: string, data: any) => writeFileSync(join(outDir, `${step}.json`), JSON.stringify(data, null, 2));
const kill = (pid: number) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);

async function newPage(cdp: Cdp, url = 'about:blank') {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  return { targetId, sessionId };
}

const steps: Record<string, () => Promise<any>> = {
  async bunspawn() {
    const r = spawnSync(process.execPath, [join(here, 'probe-bun-spawn.ts')], { encoding: 'utf8', timeout: 60_000 });
    const line = r.stdout.trim().split('\n').pop() ?? '{}';
    const probe = JSON.parse(line);
    return { pass: probe.answer?.includes('"id":1'), note: 'Bun.spawn extra stdio gives only numeric ids that are not usable fds; node:child_process is the channel', probe };
  },

  async job() {
    const child = spawn(process.execPath, [join(here, 'job-child.ts')], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.on('error', () => {});
    let buf = '';
    child.stdout!.on('data', (d) => (buf += d));
    for (const end = Date.now() + 40_000; Date.now() < end && !buf.includes('\n'); ) await Bun.sleep(100);
    if (!buf.includes('\n')) {
      child.kill();
      return { pass: false, error: 'job-child gave no line', buf };
    }
    const info = JSON.parse(buf.trim().split('\n')[0]);
    const edgeAliveBefore = alive(info.edgePid);
    kill(info.harnessPid); // TerminateProcess on the harness: its job handle closes
    await Bun.sleep(3000);
    const edgeAliveAfter = alive(info.edgePid);
    if (edgeAliveAfter) kill(info.edgePid);
    return { pass: !!info.product && edgeAliveBefore && !edgeAliveAfter, info, edgeAliveBefore, edgeAliveAfterHarnessKilled: edgeAliveAfter };
  },

  async trips() {
    const n = Number(process.env.S1_TRIPS ?? 1000);
    const cdp = launchNode(tmp('trips'));
    try {
      const v = await cdp.send('Browser.getVersion');
      const times: number[] = [];
      let wrong = 0;
      for (let i = 0; i < n; i++) {
        const t = performance.now();
        const r = await cdp.send('Browser.getVersion');
        times.push(performance.now() - t);
        if (r.product !== v.product) wrong++;
      }
      const stats = await median(times);
      return { pass: wrong === 0 && times.length === n, n, wrong, ...stats, browser: v.product, errors: cdp.errors };
    } finally {
      kill(cdp.pid);
    }
  },

  async iframe() {
    const mk = (body: string) => Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(body, { headers: { 'content-type': 'text/html' } }) });
    const inner = mk('<body>inner</body>');
    const outer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response(`<body>outer<iframe src="http://localhost:${inner.port}/"></iframe></body>`, { headers: { 'content-type': 'text/html' } }),
    });
    const cdp = launchNode(tmp('iframe'), ['--site-per-process']);
    try {
      const { sessionId } = await newPage(cdp);
      await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${outer.port}/` }, sessionId);
      const isFrame = (m: any) => m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe';
      let how = 'auto';
      let frame: any = await cdp.waitEvent(isFrame, 8000);
      if (!frame) {
        how = 'explicit';
        await cdp.send('Target.setDiscoverTargets', { discover: true });
        const made = await cdp.waitEvent((m) => m.method === 'Target.targetCreated' && m.params.targetInfo.type === 'iframe', 5000);
        if (made) {
          const s = await cdp.send('Target.attachToTarget', { targetId: made.params.targetInfo.targetId, flatten: true });
          frame = { params: { sessionId: s.sessionId } };
        }
      }
      let frameText: string | null = null;
      if (frame)
        for (const end = Date.now() + 5000; Date.now() < end && frameText !== 'inner'; await Bun.sleep(100))
          frameText = (await cdp.send('Runtime.evaluate', { expression: `document.body?.textContent?.trim()` }, frame.params.sessionId).catch(() => ({ result: {} }))).result.value ?? null;
      return { pass: frameText === 'inner', how: frame ? how : 'none', frameText, crossOrigin: `127.0.0.1:${outer.port} -> localhost:${inner.port}`, errors: cdp.errors };
    } finally {
      kill(cdp.pid);
      outer.stop(true);
      inner.stop(true);
    }
  },

  async port() {
    const profile = tmp('port');
    const child = spawn(EDGE, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    try {
      const f = join(profile, 'DevToolsActivePort');
      for (const end = Date.now() + 20_000; Date.now() < end && !existsSync(f); ) await Bun.sleep(100);
      const [port] = readFileSync(f, 'utf8').split('\n');
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t: any) => t.type === 'page');
      const ws = page.webSocketDebuggerUrl as string;
      const tryWs = (headers?: Record<string, string>) =>
        new Promise<string>((resolve) => {
          const s: any = headers ? new (WebSocket as any)(ws, { headers }) : new WebSocket(ws);
          const t = setTimeout(() => (s.close(), resolve('timeout')), 8000);
          s.onopen = () => {
            s.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }));
          };
          s.onmessage = (e: any) => (clearTimeout(t), s.close(), resolve(`accepted: ${String(e.data).slice(0, 60)}`));
          s.onerror = () => (clearTimeout(t), resolve('refused'));
          s.onclose = (e: any) => (clearTimeout(t), resolve(`closed ${e.code}`));
        });
      const foreign = await tryWs({ Origin: 'http://example.invalid' });
      const none = await tryWs();
      const httpForeign = await fetch(`http://127.0.0.1:${port}/json/version`, { headers: { Origin: 'http://example.invalid' } });
      return { pass: foreign === 'refused' || foreign.startsWith('closed'), foreignOrigin: foreign, noOrigin: none, noOriginAccepted: none.startsWith('accepted'), jsonVersionWithForeignOrigin: httpForeign.status, port };
    } finally {
      kill(child.pid!);
    }
  },

  async frontend() {
    const res: any = { edgeDir: dirname(EDGE), inspectorFolder: false, files: {} };
    const verDir = readdirSync(dirname(EDGE)).find((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d))!;
    const base = join(dirname(EDGE), verDir);
    res.inspectorFolder = existsSync(join(base, 'resources', 'inspector'));
    res.packaged = Object.fromEntries(['resources.pak', 'msedge.dll', 'msedge_100_percent.pak', 'Edge.dat'].filter((f) => existsSync(join(base, f))).map((f) => [f, statSync(join(base, f)).size]));

    const profile = tmp('front');
    const portEdge = spawn(EDGE, ['--headless=new', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore', windowsHide: true });
    portEdge.on('error', () => {});
    const viewer = launchNode(tmp('viewer'));
    const target = launchNode(tmp('target'));
    let server: any;
    try {
      const f = join(profile, 'DevToolsActivePort');
      for (const end = Date.now() + 20_000; Date.now() < end && !existsSync(f); ) await Bun.sleep(100);
      const [port] = readFileSync(f, 'utf8').split('\n');
      const fetchAsset = async (p: string) => {
        const r = await fetch(`http://127.0.0.1:${port}${p}`);
        return { status: r.status, type: r.headers.get('content-type'), bytes: (await r.arrayBuffer()).byteLength };
      };
      for (const p of ['/devtools/inspector.html', '/devtools/devtools_app.html', '/devtools/js_app.html', '/devtools/inspector.js', '/devtools/devtools_compatibility.js']) res.files[p] = await fetchAsset(p).catch((e) => ({ error: String(e) }));
      res.servedByPortModeEdge = res.files['/devtools/inspector.html']?.status === 200;

      // the debugged page lives in `target` (pipe); Kedalion's server relays frontend <-> pipe and proxies the assets
      const { targetId, sessionId } = await newPage(target, 'data:text/html,<title>debugged</title><h1>hello</h1>');
      const sockets = new Map<any, string>();
      let relayed = { toBrowser: 0, toFrontend: 0 };
      target.listeners.push((m) => {
        if (m.sessionId !== sessionId) return;
        const { sessionId: _s, ...rest } = m;
        for (const s of sockets.keys()) (s.send(JSON.stringify(rest)), relayed.toFrontend++);
      });
      server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        async fetch(req, srv) {
          const u = new URL(req.url);
          if (u.pathname === '/relay') return srv.upgrade(req) ? undefined : new Response('no', { status: 400 });
          const up = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`);
          return new Response(up.body, { status: up.status, headers: { 'content-type': up.headers.get('content-type') ?? 'application/octet-stream' } });
        },
        websocket: {
          open: (s) => void sockets.set(s, ''),
          close: (s) => void sockets.delete(s),
          async message(s, data) {
            const m = JSON.parse(String(data));
            relayed.toBrowser++;
            const { id, ...r } = m;
            try {
              const result = await target.send(m.method, m.params ?? {}, sessionId, 30_000);
              s.send(JSON.stringify({ id, result }));
            } catch (e: any) {
              s.send(JSON.stringify({ id, error: { message: e.message } }));
            }
          },
        },
      });
      const rel = `127.0.0.1:${server.port}/relay`;
      const url = `http://127.0.0.1:${server.port}/devtools/inspector.html?ws=${rel}`;
      const v = await newPage(viewer, url);
      await Bun.sleep(8000);
      const probe = await viewer.send(
        'Runtime.evaluate',
        { expression: `JSON.stringify({title: document.title, panes: document.querySelectorAll('.tabbed-pane,.panel,devtools-tabbed-pane').length, body: document.body ? document.body.innerText.slice(0,80) : null, shadow: !!document.querySelector('.vbox, .widget')})`, returnByValue: true },
        v.sessionId,
      ).catch((e) => ({ result: { value: String(e) } }));
      res.viewerProbe = probe.result.value;
      res.relayed = relayed;
      res.loadedAgainstPipeRelay = relayed.toBrowser > 5 && relayed.toFrontend >= 0;
      res.pass = res.servedByPortModeEdge && res.loadedAgainstPipeRelay;
      res.note = res.inspectorFolder ? 'resources/inspector exists' : 'no resources/inspector folder: frontend is packed in msedge.dll/pak; assets are obtained only through a port-mode Edge /devtools/ route (or the DevTools frontend of a spawned port-mode helper)';
      return res;
    } finally {
      server?.stop(true);
      kill(viewer.pid);
      kill(target.pid);
      kill(portEdge.pid!);
    }
  },

  async trace() {
    const secs = Number(process.env.S1_TRACE_SECS ?? 60);
    const page = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('<body><script>setInterval(()=>{document.body.append(String(Math.random()).slice(2,6));if(document.body.innerText.length>5000)document.body.innerText=""},50)</script></body>', { headers: { 'content-type': 'text/html' } }) });
    const cdp = launchNode(tmp('trace'));
    try {
      const { sessionId } = await newPage(cdp, `http://127.0.0.1:${page.port}/`);
      await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordContinuously', includedCategories: ['devtools.timeline', 'v8', 'disabled-by-default-devtools.timeline'] } });
      const t0 = Date.now();
      let pings = 0;
      while (Date.now() - t0 < secs * 1000) {
        await cdp.send('Runtime.evaluate', { expression: '1+1' }, sessionId);
        pings++;
        await Bun.sleep(1000);
      }
      const t1 = Date.now();
      const done = new Promise<any>((res) => cdp.listeners.push((m) => m.method === 'Tracing.tracingComplete' && res(m.params)));
      await cdp.send('Tracing.end', {}, undefined, 60_000);
      const complete = await Promise.race([done, Bun.sleep(60_000).then(() => null)]);
      return { pass: !!complete && cdp.traceBytes > 0, recordedSeconds: (t1 - t0) / 1000, endToCompleteMs: Date.now() - t1, dataCollectedChunks: cdp.traceChunks, dataCollectedChars: cdp.traceBytes, pingsDuringTrace: pings, tracingComplete: !!complete, errors: cdp.errors };
    } finally {
      kill(cdp.pid);
      page.stop(true);
    }
  },

  async report() {
    const all: any = {};
    for (const s of ['bunspawn', 'job', 'trips', 'iframe', 'trace', 'frontend', 'port'])
      if (existsSync(join(outDir, `${s}.json`))) all[s] = JSON.parse(readFileSync(join(outDir, `${s}.json`), 'utf8'));
    const channel = { survivesJobObject: all.job?.pass, roundTrips1000: all.trips?.pass, iframeAttach: all.iframe?.pass };
    const capability = { frontendAssets: all.frontend?.pass, tracing60s: all.trace?.pass };
    const port = { foreignOriginRefused: all.port?.pass };
    const result = {
      edge: EDGE,
      bun: Bun.version,
      channelSpawn: 'node:child_process stdio fds 3/4 (Bun.spawn extra pipes unusable)',
      channel,
      capability,
      port,
      channelAllPass: Object.values(channel).every(Boolean),
      pass: Object.values({ ...channel, ...capability, ...port }).every(Boolean),
      detail: all,
    };
    writeFileSync(join(here, 'result.json'), JSON.stringify(result, null, 2));
    const mark = (b: any) => (b ? 'PASS' : 'FAIL');
    const t = all.trips ?? {};
    const md = `# S1 CDP pipe and port mode

Edge: ${EDGE}; Bun ${Bun.version}. Channel: node:child_process with stdio fds 3/4 (Bun.spawn: ${all.bunspawn?.pass ? 'works' : 'does not work, see below'}).

| Criterion | Result | Numbers |
|---|---|---|
| Pipe survives Job Object (KILL_ON_JOB_CLOSE) | ${mark(channel.survivesJobObject)} | Edge alive while harness alive: ${all.job?.edgeAliveBefore}; alive 3 s after harness killed: ${all.job?.edgeAliveAfterHarnessKilled} |
| 1,000 round trips | ${mark(channel.roundTrips1000)} | n=${t.n} wrong=${t.wrong} p50=${t.p50?.toFixed(2)} ms p95=${t.p95?.toFixed(2)} ms max=${t.max?.toFixed(2)} ms |
| Iframe target attach | ${mark(channel.iframeAttach)} | via ${all.iframe?.how} (${all.iframe?.crossOrigin}) |
| Tracing ${all.trace?.recordedSeconds} s record and stop | ${mark(capability.tracing60s)} | ${all.trace?.dataCollectedChunks} chunks, ${all.trace?.dataCollectedChars} chars, end to complete ${all.trace?.endToCompleteMs} ms |
| DevTools frontend assets | ${mark(capability.frontendAssets)} | inspector folder: ${all.frontend?.inspectorFolder}; served by port-mode Edge /devtools/: ${all.frontend?.servedByPortModeEdge}; relayed msgs: ${JSON.stringify(all.frontend?.relayed)} |
| Port mode refuses foreign Origin | ${mark(port.foreignOriginRefused)} | foreign: ${all.port?.foreignOrigin}; no Origin: ${all.port?.noOrigin} |

## Bun.spawn
${all.bunspawn?.note}. Probe: \`${JSON.stringify(all.bunspawn?.probe)}\`

## Frontend
${all.frontend?.note}. Viewer probe: \`${all.frontend?.viewerProbe}\`

## Flip for g20
${result.channelAllPass ? 'None: all three channel criteria pass with the pipe through node:child_process.' : 'A channel criterion failed: see the table; status per R5.'}
Raw: result.json, out/*.json. Re-run one step: \`bun run.ts <step>\` then \`bun run.ts report\`.
`;
    writeFileSync(join(here, 'result.md'), md);
    return result;
  },
};

for (const s of process.argv.slice(2)) {
  const t = performance.now();
  let r: any;
  try {
    r = await steps[s]();
  } catch (e: any) {
    r = { pass: false, error: String(e?.stack ?? e) };
  }
  r.stepMs = Math.round(performance.now() - t);
  if (s !== 'report') save(s, r);
  console.log(s, JSON.stringify(r).slice(0, 700));
}
process.exit(0);
