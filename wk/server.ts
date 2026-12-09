// Spike WK server, runs in a Worker (the main thread is blocked in webview_run).
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';

const home = process.env.WK_HOME!;
const name = process.env.WK_NAME!;
const root = import.meta.dir;
const page = join(root, 'page');
const s5probe = join(root, '..', 's5', 'probe.js');
const posted: Record<string, unknown> = {};

const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });

const harness = `<!doctype html><meta charset=utf-8><title>WK</title><style>body{margin:0}iframe{border:0;display:block}</style>
<script type=module>
const post=(n,b)=>fetch('/posted/'+n,{method:'POST',body:JSON.stringify(b)});
try{
  const f=document.createElement('iframe');f.width=1280;f.height=800;f.src='/page/index.html?frame=1';
  const loaded=new Promise(r=>f.onload=r);document.body.replaceChildren(f);await loaded;
  await post('iframe',await f.contentWindow.wkRun('iframe'));
}catch(e){await post('iframe',{error:String(e?.stack??e)})}
location.href='/page/index.html?top=1';
</script>`;

function finish() {
  writeFileSync(join(home, 'result.tmp'), JSON.stringify({ name, platform: process.platform, ...posted }, null, 1));
  renameSync(join(home, 'result.tmp'), join(home, 'result.json'));
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  idleTimeout: 120,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (req.method === 'POST' && path.startsWith('/posted/')) {
      const key = path.slice(8);
      posted[key] = await req.json();
      if (key === 'top') finish();
      return Response.json({ ok: true });
    }
    if (path === '/h') return html(harness);
    if (path === '/probe.js') return new Response(Bun.file(s5probe));
    if (path === '/probe-wk.js') return new Response(Bun.file(join(root, 'probe-wk.js')));
    if (path.startsWith('/page/')) {
      const file = normalize(join(root, path));
      if (!file.startsWith(page) || !existsSync(file)) return new Response(null, { status: 404 });
      if (file.endsWith('index.html'))
        return html(readFileSync(file, 'utf8').replace('</head>', '<script src="/probe.js"></script><script src="/probe-wk.js"></script></head>'));
      return new Response(Bun.file(file));
    }
    return new Response(null, { status: 404 });
  },
});
writeFileSync(join(home, 'port.tmp'), String(server.port));
renameSync(join(home, 'port.tmp'), join(home, 'port'));
