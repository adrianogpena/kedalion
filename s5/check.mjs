// Spike S5: Nocturne in Playwright WebKit, with Chromium as the reference. No screenshots.
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { compare } from './compare.mjs';

const dir = dirname(fileURLToPath(import.meta.url));
const root = join(dir, 'nocturne');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  const file = normalize(join(root, new URL(req.url, 'http://x').pathname));
  const body = file.startsWith(root) ? await readFile(file).catch(() => null) : null;
  res.writeHead(body ? 200 : 404, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body ?? '');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/index.html`;

const THEMES = ['ink', 'dusk', 'slate', 'paper'], WIDTHS = [1280, 600];
const result = { platform: process.platform, at: new Date().toISOString(), engines: {}, raw: {}, compare: [] };
for (const [name, type] of Object.entries({ chromium, webkit })) {
  const browser = await type.launch();
  const errors = [];
  result.engines[name] = { version: browser.version(), pageErrors: errors };
  for (const width of WIDTHS) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.on('pageerror', (e) => errors.push(`${width}: ${e.message}`));
    await page.goto(url);
    await page.addScriptTag({ path: join(dir, 'probe.js') });
    await page.waitForTimeout(1500);
    for (const theme of THEMES) result.raw[`${name}-${width}-${theme}`] = await page.evaluate((t) => window.nocturneProbe(t), theme);
    await page.close();
  }
  await browser.close();
}
server.close();
for (const width of WIDTHS)
  for (const theme of THEMES) result.compare.push({ width, theme, ...compare(result.raw[`webkit-${width}-${theme}`], result.raw[`chromium-${width}-${theme}`]) });
result.pass = result.compare.every((c) => c.breaks.length === 0);
result.referenceSelfCheck = THEMES.flatMap((t) => WIDTHS.map((w) => compare(result.raw[`chromium-${w}-${t}`], null).breaks.length)).every((n) => n === 0);
await writeFile(join(dir, 'result.json'), JSON.stringify(result));
const { raw, ...shown } = result;
console.log(JSON.stringify({ ...shown, features: raw['webkit-1280-dusk'].features }, null, 1));
