import { normalizeWebAddress } from '../../address.ts';
import { compactUrl, decodeOperations, prettyBody, STATIC_TYPES, summarizeRequest } from '../../ops.ts';
import { stepLogFor } from './steps.ts';
import { bool, FRAME, jsonPick, num, pageSession, resolveTab, runtimeEval, shortFrameUrl, str, withTimeout } from './page-util.ts';
import { PAGE_LIB } from './page-lib.ts';
import { challengeNote, DEFAULT_SNAPSHOT_CHARS, type PageSnapshot, renderSnapshot, SNAPSHOT_SECTIONS, type SnapshotSection } from './snapshot.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { writeOutput } from './resource.ts';
import { failResult, type McpTool, textResult, type ToolContext, type ToolSchema } from './types.ts';

const TAB = { type: 'string', description: 'Tab id from browser_tabs; default the active tab.' } as const;
const schema = (properties: ToolSchema['properties'], required: string[] = []): ToolSchema => ({
  type: 'object',
  properties: { ...properties, tab: TAB },
  ...(required.length ? { required } : {}),
});

const BODY_SLICE = 8000;
const BODY_SLICE_MAX = 15_000;
const REQUEST_BODY_SLICE = 3000;
const GREP_CONTEXT = 2;

/** One slice of a response body (or only its lines matching `grep`), with how to read the rest. */
function sliceBody(body: string, note: string, offset: number, limit: number, grep?: string): string {
  if (grep) {
    const lines = body.split('\n');
    const needle = grep.toLowerCase();
    const keep = new Set<number>();
    lines.forEach((l, i) => {
      if (l.toLowerCase().includes(needle)) for (let k = Math.max(i - GREP_CONTEXT, 0); k <= Math.min(i + GREP_CONTEXT, lines.length - 1); k++) keep.add(k);
    });
    if (!keep.size) return `Response body${note}: no line contains "${grep}" (${lines.length} lines, ${body.length} chars).`;
    const out: string[] = [];
    let prev = -2;
    for (const i of [...keep].sort((x, y) => x - y)) {
      if (i !== prev + 1) out.push('--');
      out.push(`${i + 1}: ${lines[i]!.length > 500 ? `${lines[i]!.slice(0, 500)}...` : lines[i]}`);
      prev = i;
    }
    return `Response body${note}, lines matching "${grep}" (line numbers):\n${out.join('\n')}`;
  }
  const start = Math.min(Math.max(offset, 0), body.length);
  const size = Math.min(Math.max(limit, 1), BODY_SLICE_MAX);
  const end = Math.min(start + size, body.length);
  const tail = end < body.length ? `\n... [response body chars ${start}-${end} of ${body.length}] pass bodyOffset=${end} (bodyLimit up to ${BODY_SLICE_MAX}) for the next part, or grep=<text> for matching lines` : '';
  return `Response body${note}:\n${body.slice(start, end)}${tail}`;
}

/** Waits (up to `ms`) for the main-document request after `since` and returns its failure text, if it failed. */
async function navFailure(ctx: ToolContext, tab: string, since: number, ms = 2000): Promise<string | undefined> {
  const logs = ctx.service.logs(tab);
  if (!logs) return undefined;
  const deadline = Date.now() + ms;
  for (;;) {
    const main = logs.network.entries({ since, filter: { type: 'document' } }).at(-1);
    if (main?.failed && main.failed !== 'canceled') return main.failed;
    if (main?.done) return undefined;
    if (Date.now() >= deadline) return undefined;
    await new Promise((res) => setTimeout(res, 100));
  }
}

const lastNetworkId = (ctx: ToolContext, tab: string): number => ctx.service.logs(tab)?.network.entries({ limit: 1 }).at(-1)?.id ?? 0;

/**
 * Waits (up to `timeoutMs`) until the tab has loaded, then reports the final URL, title, HTTP status of
 * the main document and a bot check covering the page.
 */
export async function loadReport(ctx: ToolContext, tab: string, since: number, timeoutMs = 15_000, waitFrame?: string): Promise<string> {
  const session = ctx.service.tabs().session(tab);
  const deadline = Date.now() + timeoutMs;
  await new Promise((res) => setTimeout(res, 200));
  let done = false;
  while (Date.now() < deadline) {
    const info = ctx.service.tabs().list().find((t) => t.id === tab);
    if (!info) return `Tab ${tab} was closed.`;
    if (!info.loading) {
      const r = await runtimeEval(session, 'document.readyState', { returnByValue: true, awaitPromise: false, timeoutMs: 3000 }).catch(() => undefined);
      if (r?.ok && r.value !== 'loading') {
        done = true;
        break;
      }
    }
    await new Promise((res) => setTimeout(res, 150));
  }
  const r = await runtimeEval(session, `(() => { const kd = ${PAGE_LIB}; return { title: document.title, url: location.href, challenge: kd.challenge() }; })()`, { returnByValue: true, awaitPromise: false, timeoutMs: 5000 }).catch(() => undefined);
  const v = (r?.ok ? r.value : undefined) as { title: string; url: string; challenge: string | null } | undefined;
  const main = ctx.service.logs(tab)?.network.entries({ since, filter: { type: 'document' } }).at(-1);
  const lines = [`URL: ${v?.url ?? '?'}`, `Title: ${v?.title || '(none)'}`];
  if (main?.status) lines.push(`Status: ${main.status}`);
  if (!done) lines.push(`Still loading after ${Math.round(timeoutMs / 1000)}s.`);
  else if (v?.title && BOOT_TITLE.test(v.title.trim())) lines.push(`Page still loading the app: the title is "${v.title.trim()}"; browser_wait_for text or eval until the app is ready, or reload if it never changes.`);
  if (waitFrame) {
    const needle = waitFrame.toLowerCase();
    const find = () => ctx.service.tabs().frames(tab).findIndex((f) => f.url.toLowerCase().includes(needle));
    const frameDeadline = Date.now() + Math.max(deadline - Date.now(), 5000);
    while (find() < 0 && Date.now() < frameDeadline) await new Promise((res) => setTimeout(res, 200));
    const i = find();
    lines.push(i >= 0 ? `Iframe ${i + 1} ready: ${shortFrameUrl(ctx.service.tabs().frames(tab)[i]!.url)}` : `No iframe matching "${waitFrame}" appeared.`);
  }
  if (v?.challenge) lines.push(challengeNote(v.challenge));
  return lines.join('\n');
}

/** Titles an app shows while it boots (SmartGWT "Contacting Miles…", "Loading…"). */
export const BOOT_TITLE = /^(contacting|loading|please wait|starting|initiali[sz]ing|connecting)\b|\.\.\.$|…$/i;

/** Why a tab looks stale, or '' when it does not. `seen` maps url to the first tab id showing it. */
export function staleReason(t: { id: string; title: string; url: string }, seen: Map<string, string>, since?: number): string {
  if (!t.url || t.url === 'about:blank') return 'blank';
  if (BOOT_TITLE.test(t.title.trim())) return `title still "${t.title.trim()}"${since ? ` after ${Math.round(since / 1000)}s` : ''}, page may be stuck loading the app`;
  const first = seen.get(t.url);
  if (first && first !== t.id) return `duplicate of ${first}`;
  seen.set(t.url, t.id);
  return '';
}

const tabLine = (t: { id: string; title: string; url: string; loading: boolean }, active: boolean, pinned = false, stale = '') => `${active ? '*' : ' '} ${t.id}${pinned ? ' [pinned]' : ''}  ${t.title || '(untitled)'}  ${t.url}${t.loading ? '  (loading)' : ''}${stale ? `  [stale: ${stale}]` : ''}`;

const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)$/i;

/** Browser boilerplate that is the same on every request; hidden unless allHeaders=true. */
const BORING_HEADER = /^(sec-ch-ua.*|sec-fetch-.*|user-agent|accept-encoding|accept-language|accept|priority|connection|pragma|:authority|:method|:path|:scheme|referer|cache-control|x-amzn-trace-id|date|vary|strict-transport-security)$/i;

/** One `name: value` line per header; credentials are replaced by their length, boilerplate is counted instead of listed. */
const headerLines = (h: Record<string, string>, all = false): string => {
  const entries = Object.entries(h);
  const shown = all ? entries : entries.filter(([k]) => !BORING_HEADER.test(k));
  const lines = shown.map(([k, v]) => `${k}: ${SECRET_HEADER.test(k) ? `[hidden, ${v.length} chars]` : v}`);
  if (shown.length < entries.length) lines.push(`(${entries.length - shown.length} browser boilerplate headers hidden; allHeaders=true shows them)`);
  return lines.join('\n');
};

/** `iframe <long url>` as `iframe <short label>`. */
const frameLabel = (label: string): string => (label.startsWith('iframe ') ? `iframe ${shortFrameUrl(label.slice(7))}` : label);

export const pageTools: McpTool[] = [
  {
    name: 'browser_tabs',
    description:
      'List the open tabs of the Browser view (the active one is marked with *). Starts the browser when it is not running. frames=true also lists the cross-origin iframes (numbered, with a short label; pass the number or a URL part as `frame` to browser_snapshot, browser_extract, browser_eval, browser_wait_for or browser_network to read inside one). tab limits the list to one tab. pin=<id> marks a tab as in use for a test (it is never reused or navigated by the tab limit); unpin=<id> frees it. At the tab limit (setting) browser_open newTab reuses the least recently used unpinned tab, so pin the tabs a test needs and unpin them when done.',
    inputSchema: {
      type: 'object',
      properties: {
        frames: { type: 'boolean', description: 'List the cross-origin iframes of each tab.' },
        tab: { type: 'string', description: 'Only this tab id.' },
        pin: { type: 'string', description: 'Tab id to pin.' },
        unpin: { type: 'string', description: 'Tab id to unpin.' },
        closeStale: { type: 'boolean', description: 'Close blank (about:blank) tabs and duplicates of another tab\'s URL; never the active or a pinned tab. Tabs stuck on a boot title ("Contacting Miles…") are only flagged.' },
      },
    },
    async run(a, ctx) {
      await ctx.ready();
      for (const [key, on] of [['pin', true], ['unpin', false]] as const) {
        const id = str(a, key);
        if (!id) continue;
        if (!ctx.service.tabs().list().some((t) => t.id === id)) return failResult(`Unknown tab: ${id}.`);
        ctx.service.pin(id, on);
      }
      const active = ctx.service.activeTab();
      const closed: string[] = [];
      if (bool(a, 'closeStale')) {
        const seen = new Map<string, string>();
        for (const t of ctx.service.tabs().list()) {
          const why = staleReason(t, seen);
          if ((why === 'blank' || why.startsWith('duplicate')) && t.id !== active && !ctx.service.isPinned(t.id)) {
            await ctx.service.close(t.id).catch(() => undefined);
            closed.push(`${t.id} (${why})`);
          }
        }
      }
      const only = str(a, 'tab');
      const all = ctx.service.tabs().list();
      const seen = new Map<string, string>();
      const reasons = new Map(all.map((t) => [t.id, staleReason(t, seen)] as const));
      const list = all.filter((t) => !only || t.id === only);
      const withFrames = bool(a, 'frames');
      const lines = list.flatMap((t) => [tabLine(t, t.id === active, ctx.service.isPinned(t.id), reasons.get(t.id)), ...(withFrames ? ctx.service.tabs().frames(t.id).map((f, i) => `    frame ${i + 1}: ${shortFrameUrl(f.url)}`) : [])]);
      const head = closed.length ? [`Closed ${closed.length} stale tab${closed.length === 1 ? '' : 's'}: ${closed.join(', ')}`] : [];
      return textResult(list.length ? [...head, ...lines].join('\n') : [...head, 'No tabs are open.'].join('\n'));
    },
  },
  {
    name: 'browser_open',
    description:
      'Open a URL: in a new tab (newTab) or in the tab given (default the active tab; a new tab when none is open). Waits until the page has loaded (wait=false to return at once) and returns the final URL, title, HTTP status and a warning when a bot check (Cloudflare, hCaptcha) covers the page.',
    inputSchema: schema(
      {
        url: { type: 'string', description: 'Address; a bare host gets https://.' },
        newTab: { type: 'boolean', description: 'Open in a new tab.' },
        wait: { type: 'boolean', description: 'Wait for the load and report the result, default true.' },
        timeoutMs: { type: 'integer', description: 'Longest wait for the load, default 15000, at most 60000.' },
        waitFrame: { type: 'string', description: 'After the load, also wait until a cross-origin iframe whose URL contains this text exists (embedded apps load late); reports its number.' },
      },
      ['url'],
    ),
    async run(a, ctx) {
      await ctx.ready();
      let url: string;
      try {
        url = normalizeWebAddress(str(a, 'url') ?? '');
      } catch (e) {
        return failResult((e as Error).message);
      }
      const wanted = str(a, 'tab');
      const target = wanted ?? ctx.service.activeTab();
      const wait = a.wait !== false;
      const timeout = Math.min(Math.max(num(a, 'timeoutMs') ?? 15_000, 1000), 60_000);
      const waitFrame = str(a, 'waitFrame');
      if (bool(a, 'newTab') || !target) {
        const { tab: t, reused } = await ctx.service.openManaged(url);
        const note = reused ? ' (tab limit reached: reused the least recently used unpinned tab)' : '';
        const failed = await navFailure(ctx, t.id, 0);
        if (failed) return failResult(`Navigation failed: ${failed} (tab ${t.id}, ${url})`);
        return textResult(wait ? `Opened in tab ${t.id}${note}\n${await loadReport(ctx, t.id, 0, timeout, waitFrame)}` : `Opened ${t.url} in tab ${t.id}${note}`);
      }
      const tab = await resolveTab(ctx, { tab: target });
      const since = lastNetworkId(ctx, tab);
      const navError = (await ctx.service.navigate(tab, url)) ?? (await navFailure(ctx, tab, since));
      if (navError) return failResult(`Navigation failed: ${navError}`);
      return textResult(wait ? `Loaded in tab ${tab}\n${await loadReport(ctx, tab, since, timeout, waitFrame)}` : `Navigating tab ${tab} to ${url}`);
    },
  },
  {
    name: 'browser_navigate',
    description: 'Go back, go forward, reload or stop loading; goto loads `url` in the tab (like browser_open without newTab).',
    inputSchema: schema({ action: { type: 'string', enum: ['back', 'forward', 'reload', 'stop', 'goto'] }, url: { type: 'string', description: 'Address for goto.' } }, ['action']),
    async run(a, ctx) {
      if (a.action === 'goto') {
        if (!str(a, 'url')) return failResult('goto needs url.');
        return pageTools.find((t) => t.name === 'browser_open')!.run({ url: a.url, ...(str(a, 'tab') ? { tab: a.tab } : {}) }, ctx);
      }
      const tab = await resolveTab(ctx, a);
      const since = lastNetworkId(ctx, tab);
      await ctx.service.action(tab, a.action as 'back' | 'forward' | 'reload' | 'stop');
      if (a.action !== 'stop') {
        const failed = await navFailure(ctx, tab, since);
        if (failed) return failResult(`Navigation failed: ${failed}`);
        return textResult(`${a.action} done on tab ${tab}\n${await loadReport(ctx, tab, since)}`);
      }
      return textResult(`${a.action} done on tab ${tab}`);
    },
  },
  {
    name: 'browser_screenshot',
    description:
      'Screenshot of the page as a PNG: the viewport, the whole page (fullPage), one element (selector) or a rectangle (clip=x,y,width,height in page pixels). A selector shot covers the element and everything drawn outside its box by absolutely positioned children (SmartGWT containers), so it shows the whole widget; exact=true uses the element box only. scale (0.1 to 3) shrinks or enlarges the image.',
    inputSchema: schema({
      fullPage: { type: 'boolean' },
      selector: { type: 'string', description: 'CSS selector of one element.' },
      exact: { type: 'boolean', description: 'With selector: only the element box, not its overflowing children.' },
      clip: { type: 'string', description: 'Rectangle "x,y,width,height" in page pixels (with selector: relative to the element).' },
      scale: { type: 'number', description: 'Image scale, default 1.' },
    }),
    async run(a, ctx) {
      const { session } = await pageSession(ctx, a);
      const params: Record<string, unknown> = { format: 'png' };
      const selector = str(a, 'selector');
      const scale = Math.min(Math.max(num(a, 'scale') ?? 1, 0.1), 3);
      const clipText = str(a, 'clip');
      const clip = clipText ? clipText.split(/[,\s]+/).map(Number) : undefined;
      if (clip && (clip.length !== 4 || clip.some((n) => !Number.isFinite(n)) || clip[2]! <= 0 || clip[3]! <= 0)) return failResult('clip must be "x,y,width,height" with a positive width and height.');
      if (selector) {
        const r = await runtimeEval(
          session,
          `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const q = el.getBoundingClientRect(); let l = q.left, t = q.top, rt = q.right, b = q.bottom; if (${!bool(a, 'exact')}) for (const c of el.querySelectorAll('*')) { const r = c.getBoundingClientRect(); if (r.width < 1 || r.height < 1 || getComputedStyle(c).visibility === 'hidden') continue; l = Math.min(l, r.left); t = Math.min(t, r.top); rt = Math.max(rt, r.right); b = Math.max(b, r.bottom); } l += scrollX; t += scrollY; rt += scrollX; b += scrollY; l = Math.max(l, 0); t = Math.max(t, 0); return { x: l, y: t, width: Math.min(rt - l, 6000), height: Math.min(b - t, 6000) }; })()`,
          { returnByValue: true, awaitPromise: false },
        );
        const box = r.value as { x: number; y: number; width: number; height: number } | null | undefined;
        if (!r.ok || !box) return failResult(r.ok ? `No element matches ${selector}` : r.text);
        params.clip = clip ? { x: box.x + clip[0]!, y: box.y + clip[1]!, width: clip[2], height: clip[3], scale } : { ...box, scale };
        params.captureBeyondViewport = true;
      } else if (clip) {
        params.clip = { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale };
        params.captureBeyondViewport = true;
      } else if (bool(a, 'fullPage')) {
        const m = await session.send('Page.getLayoutMetrics');
        const size = m.cssContentSize ?? m.contentSize;
        params.clip = { x: 0, y: 0, width: size.width, height: size.height, scale };
        params.captureBeyondViewport = true;
      }
      const shot = await withTimeout(session.send('Page.captureScreenshot', params), 15_000, 'The screenshot timed out');
      return { content: [{ type: 'image', data: String(shot.data), mimeType: 'image/png' }] };
    },
  },
  {
    name: 'browser_snapshot',
    description:
      'Text snapshot of the page: title, url, a bot-check warning when one covers the page, headings, form fields (ref, password values masked), Clickable elements (buttons, links, tabs, td/div clickables, menu items, each with a ref e1.. usable by browser_click/type/fill/select until the next snapshot or navigation; runs of more than 6 similar items such as tiles or checkboxes are folded into a count, section=clickable lists all), links (30 per page), images (img and CSS background images with ref, name, alt, size, loaded state, nearest heading and real source; sprite sheets with their cells) and visible text, pruned to maxChars. main=true limits it to the main content (article, wiki body) without navigation; scope limits it to a container (selector or its text); section limits it to headings, fields, clickable, links, images, grid or text (section=grid returns the grids and tables of the scope as TSV with their header row, including SmartGWT grids; only the rows the page has rendered); limit and offset page Clickable, Links and Images. loadLazy scrolls the page first so lazy images load.',
    inputSchema: schema({
      maxChars: { type: 'integer', description: `Budget of the snapshot, default ${DEFAULT_SNAPSHOT_CHARS}.` },
      scope: { type: 'string', description: 'CSS selector or text of a container.' },
      main: { type: 'boolean', description: 'Only the main content (article, main, wiki body), without navigation and sidebars. Inside a frame the whole frame is read unless main=true.' },
      section: { type: 'string', enum: SNAPSHOT_SECTIONS, description: 'Only this section.' },
      limit: { type: 'integer', description: 'Items of Clickable, Links and Images, default 60, 30 and 30.' },
      offset: { type: 'integer', description: 'Items of Clickable, Links and Images to skip.' },
      loadLazy: { type: 'boolean', description: 'Scroll through the page first so lazy-loaded images load (up to a few seconds).' },
      minRows: { type: 'integer', description: 'With section=grid: leave out grids with fewer rows (default 2 for the whole page, 1 with a scope); the ids of the left-out grids are listed.' },
      frame: FRAME,
    }),
    async run(a, ctx) {
      const { session } = await pageSession(ctx, a);
      const section = str(a, 'section') as SnapshotSection | undefined;
      const sections = section ? [section] : undefined;
      if (bool(a, 'loadLazy')) await runtimeEval(session, `(() => { const kd = ${PAGE_LIB}; return kd.loadLazy(); })()`, { returnByValue: true, awaitPromise: true, timeoutMs: 20_000 });
      const args = [JSON.stringify(str(a, 'scope') ?? null), (!sections || section === 'clickable'), str(a, 'frame') ? a.main === true : bool(a, 'main'), !sections || section === 'images', section === 'grid', num(a, 'minRows') ?? 'null'];
      const r = await runtimeEval(session, `(() => { const kd = ${PAGE_LIB}; return kd.snapshot(${args.join(', ')}); })()`, { returnByValue: true, awaitPromise: false, timeoutMs: 15_000 });
      if (!r.ok) return failResult(r.text);
      if ((r.value as { error?: string }).error) return failResult((r.value as { error: string }).error);
      const maxChars = Math.min(Math.max(num(a, 'maxChars') ?? DEFAULT_SNAPSHOT_CHARS, 200), 19_000);
      return textResult(renderSnapshot(r.value as PageSnapshot, { maxChars, sections, limit: num(a, 'limit'), offset: num(a, 'offset') }), 'Pass a smaller maxChars.');
    },
  },
  {
    name: 'browser_console',
    description: 'Console messages of the tab (newest last). Each line starts with its id; pass since=<id> for later messages.',
    inputSchema: schema({
      level: { type: 'string', enum: ['log', 'info', 'warn', 'error', 'debug'] },
      since: { type: 'integer', description: 'Only messages with an id above this.' },
      limit: { type: 'integer', description: 'Newest N messages, default 50.' },
      text: { type: 'string', description: 'Only messages containing this text.' },
    }),
    async run(a, ctx) {
      const tab = await resolveTab(ctx, a);
      const logs = ctx.service.logs(tab);
      if (!logs) return failResult(`Unknown tab: ${tab}`);
      const level = str(a, 'level') as 'log' | 'info' | 'warn' | 'error' | 'debug' | undefined;
      const text = str(a, 'text');
      const entries = logs.console.entries({
        ...(num(a, 'since') !== undefined ? { since: num(a, 'since')! } : {}),
        limit: num(a, 'limit') ?? 50,
        filter: { ...(level ? { level } : {}), ...(text ? { text } : {}) },
      });
      if (!entries.length) return textResult('No console messages.');
      const lines = entries.map((e) => `#${e.id} [${e.level}]${e.frame ? ` {${e.frame}}` : ''} ${e.text}${e.source ? `  (${e.source.url}:${e.source.line})` : ''}${e.stack ? `\n${e.stack.split('\n').map((l) => `    ${l}`).join('\n')}` : ''}`);
      return textResult(lines.join('\n'), 'Pass a smaller limit, or since=<last id> for newer messages.');
    },
  },
  {
    name: 'browser_network',
    description: 'Network requests of the tab, oldest first. Each line starts with its id (for browser_network_detail).',
    inputSchema: schema({
      url: { type: 'string', description: 'Only URLs containing this text.' },
      status: { type: 'integer' },
      type: { type: 'string', description: 'Resource type, e.g. XHR, Fetch, Document, Script.' },
      failedOnly: { type: 'boolean', description: 'Failed or canceled requests and HTTP 4xx/5xx.' },
      compact: { type: 'boolean', description: 'Hide successful static requests (images, styles, scripts, fonts, media) and show URLs as path plus short query values.' },
      limit: { type: 'integer', description: 'Default 50.' },
      offset: { type: 'integer', description: 'Skip this many matches, default 0.' },
      body: { type: 'string', description: 'Only requests whose decoded request body or recorded response body contains this text (case-insensitive).' },
      sinceMark: { type: 'string', description: 'Only requests after the named browser_network_mark.' },
      pendingOver: { type: 'integer', description: 'Only requests still pending after more than this many ms; shows their age.' },
      method: { type: 'string', description: 'Only this HTTP method, e.g. POST or OPTIONS (preflights).' },
      frame: { type: 'string', description: 'Only requests made by this cross-origin iframe: its number (see browser_tabs frames=true) or part of its URL.' },
    }),
    async run(a, ctx) {
      const tab = await resolveTab(ctx, a);
      const logs = ctx.service.logs(tab);
      if (!logs) return failResult(`Unknown tab: ${tab}`);
      const method = str(a, 'method')?.toUpperCase();
      const frameRef = str(a, 'frame');
      let frameNeedle: string | undefined;
      if (frameRef) {
        const frames = ctx.service.tabs().frames(tab);
        frameNeedle = (/^\d+$/.test(frameRef) ? frames[Number(frameRef) - 1]?.url : undefined) ?? frameRef;
      }
      const url = str(a, 'url');
      const type = str(a, 'type');
      const markName = str(a, 'sinceMark');
      let since: number | undefined;
      if (markName) {
        since = stepLogFor(ctx.service).networkMarks.get(markName);
        if (since === undefined) return failResult(`No network mark named ${markName}. Create it with browser_network_mark.`);
      }
      const bodyText = str(a, 'body')?.toLowerCase();
      const pendingOver = num(a, 'pendingOver');
      const now = Date.now();
      const rec = (id: number) => logs.network.recorded(id);
      let all = logs.network.entries({
        ...(since !== undefined ? { since } : {}),
        filter: { ...(url ? { text: url } : {}), ...(type ? { type } : {}), ...(num(a, 'status') !== undefined ? { status: num(a, 'status')! } : {}), ...(bool(a, 'failedOnly') ? { failed: true } : {}) },
      });
      if (pendingOver !== undefined) all = all.filter((e) => !e.done && now - (e.startedAt ?? now) > pendingOver);
      if (method) all = all.filter((e) => e.method.toUpperCase() === method);
      if (frameNeedle) all = all.filter((e) => e.frame?.toLowerCase().includes(frameNeedle!.toLowerCase()));
      if (bodyText) {
        all = all.filter((e) => {
          const r = rec(e.id);
          if (!r) return false;
          const req = r.postData ? `${r.postData}\n${prettyBody(r.postData, 'application/x-www-form-urlencoded')}` : '';
          return req.toLowerCase().includes(bodyText) || (r.body?.toLowerCase().includes(bodyText) ?? false);
        });
      }
      const compact = bool(a, 'compact');
      let hidden = 0;
      if (compact) {
        const before = all.length;
        all = all.filter((e) => e.failed || (e.status ?? 0) >= 400 || (e.method !== 'OPTIONS' && (!e.type || !STATIC_TYPES.has(e.type.toLowerCase()))));
        hidden = before - all.length;
      }
      if (!all.length) return textResult(hidden ? `No matching requests (${hidden} static or preflight hidden).` : 'No matching requests.');
      const offset = Math.max(num(a, 'offset') ?? 0, 0);
      const limit = Math.max(num(a, 'limit') ?? 50, 1);
      const page = all.slice(offset, offset + limit);
      const lines = page.map((e) => {
        const ops = summarizeRequest({ url: e.url, postData: rec(e.id)?.postData });
        const age = !e.done && e.startedAt !== undefined ? `  pending ${Math.round((now - e.startedAt) / 1000)}s` : '';
        return `#${e.id} ${e.method} ${e.status ?? (e.failed ? 'FAILED' : '...')} ${e.type ?? ''} ${compact ? compactUrl(e.url) : e.url}${e.failed ? `  (${e.failed})` : ''}${e.fromCache ? '  (cache)' : ''}${e.frame ? `  {${frameLabel(e.frame)}}` : ''}${e.timing !== undefined ? `  ${Math.round(e.timing)}ms` : ''}${age}${ops ? `  | ${ops}` : ''}`;
      });
      const more = offset + page.length < all.length ? `\n... ${all.length - offset - page.length} more (${all.length} matching); pass offset=${offset + page.length}` : '';
      const note = hidden ? `\n(${hidden} static or preflight requests hidden by compact)` : '';
      return textResult(`${lines.join('\n')}${more}${note}`, `Pass a smaller limit or offset=${offset + page.length}.`);
    },
  },
  {
    name: 'browser_network_detail',
    description: 'Headers, request body and response body of one request from browser_network. Credential headers (authorization, cookie, set-cookie) show only their length; browser boilerplate headers (sec-*, user-agent, ...) are counted, not listed, unless allHeaders=true. select returns only a JSON path of the body. Bodies of requests from before a navigation are kept (preserve logs on), capped per body.',
    inputSchema: schema(
      {
        id: { type: 'integer', description: 'Request id from browser_network.' },
        headers: { type: 'boolean', description: 'Default true; false leaves out the request and response headers.' },
        allHeaders: { type: 'boolean', description: 'Also list the browser boilerplate headers (sec-*, user-agent, accept-*, ...).' },
        select: { type: 'string', description: 'Response body: JSON path to return instead of the body, e.g. $.testRunItems[0].id (body must be JSON).' },
        decoded: { type: 'boolean', description: 'Default true: url-decoded, indented request body and the list of RPC operations.' },
        bodyOffset: { type: 'integer', description: 'Response body: first character to show, default 0.' },
        bodyLimit: { type: 'integer', description: `Response body: characters to show, default ${BODY_SLICE}, max ${BODY_SLICE_MAX}.` },
        grep: { type: 'string', description: 'Response body: only the lines containing this text (case-insensitive), with 2 lines of context.' },
        saveBody: { type: 'boolean', description: 'Write the whole decoded response body to a file in the view data folder (bodies/<id>) and return its path.' },
      },
      ['id'],
    ),
    async run(a, ctx) {
      const tab = await resolveTab(ctx, a);
      const logs = ctx.service.logs(tab);
      if (!logs) return failResult(`Unknown tab: ${tab}`);
      const save = bool(a, 'saveBody');
      const d = await logs.network.detail(a.id as number, { full: save });
      if (!d) return failResult(`No request with id ${a.id}`);
      if (save) {
        if (d.body === undefined) return failResult(`Request ${a.id} has no response body to save.`);
        const dir = resolve(ctx.dataDir, 'bodies');
        const file = resolve(dir, String(Math.trunc(Number(a.id))).replace(/[^0-9]/g, '') || '0');
        if (!file.startsWith(dir + sep)) return failResult('Invalid id.');
        await mkdir(dir, { recursive: true });
        const data = d.base64 ? Buffer.from(d.body, 'base64') : d.body;
        await writeFile(file, data);
        return textResult(`Saved response body of #${a.id} (${d.mime ?? 'unknown type'}, ${typeof data === 'string' ? Buffer.byteLength(data) : data.length} bytes) to ${file}`);
      }
      const parts = a.headers === false ? [] : [`Request headers:\n${headerLines(d.requestHeaders, bool(a, 'allHeaders'))}`, `Response headers:\n${headerLines(d.responseHeaders, bool(a, 'allHeaders'))}`];
      if (d.postData) {
        if (a.decoded === false) parts.push(`Request body:\n${d.postData}`);
        else {
          const contentType = d.requestHeaders['Content-Type'] ?? d.requestHeaders['content-type'] ?? '';
          const grep = str(a, 'grep');
          const ops = decodeOperations(d.postData).map((o, i) => ({ ...o, n: i + 1 }));
          const shown = grep ? ops.filter((o) => `${o.operation} ${o.args}`.toLowerCase().includes(grep.toLowerCase())) : ops;
          if (ops.length) parts.push(`Operations (${grep ? `${shown.length} of ${ops.length} match "${grep}"` : ops.length}):\n${shown.map((o) => `${o.n}. ${o.operation}  ${o.args}`).join('\n')}`);
          parts.push(sliceBody(prettyBody(d.postData, contentType), '', 0, REQUEST_BODY_SLICE, grep).replace(/^Response body/, 'Request body (decoded)'));
        }
      }
      if (d.body !== undefined) {
        if (d.base64) parts.push(`Response body: binary ${d.mime ?? 'unknown type'}, ${d.bodyBytes ?? Math.floor((d.body.length * 3) / 4)} bytes${d.truncated ? ' (cut)' : ''}; not shown, pass saveBody=true to write it to a file`);
        else {
          let body = d.body;
          let note = d.truncated ? ' (truncated by the app)' : '';
          const select = str(a, 'select');
          if (select) {
            try {
              const picked = jsonPick(JSON.parse(body), select);
              body = picked === undefined ? `(no value at ${select})` : typeof picked === 'string' ? picked : JSON.stringify(picked, null, 2);
              note += ` at ${select}`;
            } catch {
              parts.push('(body is not valid JSON; select ignored)');
            }
          }
          parts.push(sliceBody(body, note, num(a, 'bodyOffset') ?? 0, num(a, 'bodyLimit') ?? BODY_SLICE, str(a, 'grep')));
        }
      }
      if (d.blockedCookies?.length) parts.push(`Blocked cookies:\n${d.blockedCookies.join('\n')}`);
      if (d.frames) {
        const f = d.frames;
        parts.push(`Frames (${f.length}, newest last; payload cut at 4 KB):\n${f.map((x, i) => `${i + 1}. ${x.dir === 'sent' ? '>>' : '<<'} ${x.opcode} ${x.payload.length > 300 ? `${x.payload.slice(0, 300)}...` : x.payload}`).join('\n')}`);
      }
      return textResult(parts.join('\n\n'), 'Output is cut; use bodyOffset/bodyLimit or grep to read the response body in parts.');
    },
  },
  {
    name: 'browser_network_mark',
    description: 'Remember the current end of the network log under a name; browser_network sinceMark=<name> then lists only later requests.',
    inputSchema: schema({ name: { type: 'string' } }, ['name']),
    async run(a, ctx) {
      const tab = await resolveTab(ctx, a);
      const logs = ctx.service.logs(tab);
      if (!logs) return failResult(`Unknown tab: ${tab}`);
      const id = logs.network.entries({ limit: 1 }).at(-1)?.id ?? 0;
      stepLogFor(ctx.service).networkMarks.set(a.name as string, id);
      return textResult(`Mark ${a.name} set after request #${id}.`);
    },
  },
  {
    name: 'browser_cookies',
    description: 'List the cookies of the tab page (scope page, default) or of the whole browser (scope all). Values are shown; clear them with browser_cookies_clear.',
    inputSchema: schema({ scope: { type: 'string', enum: ['page', 'all'] }, name: { type: 'string', description: 'Only cookies whose name contains this text.' } }),
    async run(a, ctx) {
      const tab = await resolveTab(ctx, a);
      const name = str(a, 'name')?.toLowerCase();
      const list = (await ctx.service.cookies(tab, str(a, 'scope') === 'all' ? 'all' : 'page')).filter((c) => !name || c.name.toLowerCase().includes(name));
      if (!list.length) return textResult('No cookies.');
      const lines = list.map((c) => `${c.domain}${c.path}  ${c.name}=${c.value}  ${c.expires === undefined ? 'session' : `expires ${new Date(c.expires * 1000).toISOString()}`}${c.httpOnly ? ' HttpOnly' : ''}${c.secure ? ' Secure' : ''}${c.sameSite ? ` SameSite=${c.sameSite}` : ''}`);
      return textResult(lines.join('\n'), 'Pass name to narrow the list.');
    },
  },
  {
    name: 'browser_cookies_clear',
    description: 'Delete cookies: one by name (and optional domain), all of the tab page (scope page, default) or all of the browser (scope all).',
    inputSchema: schema({ scope: { type: 'string', enum: ['page', 'all'] }, name: { type: 'string', description: 'Delete only the cookies with this exact name.' }, domain: { type: 'string', description: 'With name: only this domain.' } }),
    async run(a, ctx) {
      const tab = await resolveTab(ctx, a);
      const scope = str(a, 'scope') === 'all' ? 'all' : 'page';
      const name = str(a, 'name');
      if (!name) return textResult(`Cleared ${await ctx.service.clearCookies(tab, scope)} cookies.`);
      const domain = str(a, 'domain');
      const hit = (await ctx.service.cookies(tab, scope)).filter((c) => c.name === name && (!domain || c.domain === domain));
      for (const c of hit) await ctx.service.deleteCookie(tab, c);
      return textResult(`Deleted ${hit.length} cookie${hit.length === 1 ? '' : 's'} named ${name}.`);
    },
  },
  {
    name: 'browser_eval',
    description: 'Evaluate a JavaScript expression in the page and return the result as text. saveTo writes the whole result to a file instead (for large results).',
    inputSchema: schema({
      expression: { type: 'string' },
      awaitPromise: { type: 'boolean', description: 'Wait for a returned promise, default true.' },
      timeoutMs: { type: 'integer', description: 'Default 10000.' },
      saveTo: { type: 'string', description: 'Absolute file path: write the whole result there and return only its path and size.' },
      frame: FRAME,
    }, ['expression']),
    async run(a, ctx) {
      const { session } = await pageSession(ctx, a);
      const r = await runtimeEval(session, a.expression as string, { awaitPromise: a.awaitPromise !== false, ...(num(a, 'timeoutMs') ? { timeoutMs: num(a, 'timeoutMs')! } : {}) });
      if (!r.ok) return failResult(r.text);
      const saveTo = str(a, 'saveTo');
      if (saveTo) {
        const file = await writeOutput(saveTo, r.text);
        return textResult(`Saved the result (${r.text.length} chars) to ${file}`);
      }
      return textResult(r.text, 'Return less from the expression, or pass saveTo=<file path> to get all of it in a file.');
    },
  },
  {
    name: 'browser_wait_for',
    description:
      'Wait until an element (selector) exists, the page text (or only the text of scope) contains text, or the JavaScript expression eval is truthy (e.g. a History row State cell reads Finished); fails after timeoutMs. gone=true waits until that text or selector is no longer visible (e.g. a "Loading..." overlay). idle=true waits until no XHR/fetch request has been pending for 500ms (alone or after the other condition).',
    inputSchema: schema({
      selector: { type: 'string' },
      text: { type: 'string' },
      scope: { type: 'string', description: 'With text: only look inside this container (CSS selector), e.g. a grid id.' },
      eval: { type: 'string', description: 'JavaScript expression evaluated in the page every 150ms; the wait ends when it is truthy (with gone=true: falsy). A promise is awaited.' },
      gone: { type: 'boolean', description: 'Wait until the text, selector or eval is no longer visible/truthy.' },
      idle: { type: 'boolean', description: 'Wait until no XHR/fetch is pending for 500ms.' },
      ignore: { type: 'string', description: 'With idle: URL text of requests that do not count as pending (pollers, long polls); comma separated.' },
      timeoutMs: { type: 'integer', description: 'Default 10000, at most 60000.' },
      frame: FRAME,
    }),
    async run(a, ctx) {
      const { tab, session } = await pageSession(ctx, a);
      const selector = str(a, 'selector');
      const text = str(a, 'text');
      const gone = bool(a, 'gone');
      const idle = bool(a, 'idle');
      const evalExpr = str(a, 'eval');
      const scope = str(a, 'scope');
      if (!selector && !text && !idle && !evalExpr) return failResult('Pass selector, text, eval or idle.');
      const what = evalExpr ? `eval ${JSON.stringify(evalExpr.length > 60 ? `${evalExpr.slice(0, 57)}...` : evalExpr)}` : selector ? `element ${selector}` : `text "${text}"`;
      const present = evalExpr
        ? `(async () => { try { return !!(await (${evalExpr})); } catch (e) { return false; } })()`
        : selector
        ? `(() => { try { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; if (!${gone}) return true; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; } catch (e) { return false; } })()`
        : `((${scope ? `document.querySelector(${JSON.stringify(scope)})` : 'document.body'})?.innerText ?? '').includes(${JSON.stringify(text)})`;
      const logs = ctx.service.logs(tab);
      const ignore = (str(a, 'ignore') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      const pendingList = () => (logs ? logs.network.entries().filter((e) => !e.done && !e.failed && /^(xhr|fetch)$/i.test(e.type ?? '') && Date.now() - (e.startedAt ?? Date.now()) < 30_000 && !ignore.some((x) => e.url.toLowerCase().includes(x))) : []);
      const pending = () => pendingList().length;
      const timeout = Math.min(num(a, 'timeoutMs') ?? 10_000, 60_000);
      const deadline = Date.now() + timeout;
      let quietSince = 0;
      let conditionMet = !selector && !text && !evalExpr;
      for (;;) {
        if (!conditionMet) {
          const r = await runtimeEval(session, present, { returnByValue: true, awaitPromise: !!evalExpr, timeoutMs: 5000 });
          if (!r.ok) return failResult(r.text);
          conditionMet = gone ? r.value !== true : r.value === true;
        }
        if (conditionMet && idle) {
          if (pending() === 0) {
            quietSince ||= Date.now();
            if (Date.now() - quietSince >= 500) return textResult(`${selector || text || evalExpr ? `${what} ${gone ? 'gone' : 'found'}; ` : ''}network idle`);
          } else quietSince = 0;
        } else if (conditionMet) return textResult(gone ? `Gone: ${what}` : `Found ${what}`);
        if (Date.now() >= deadline) {
          const still = conditionMet && idle ? pendingList().slice(0, 3).map((e) => `${e.method} ${compactUrl(e.url).slice(0, 100)}`) : [];
          return failResult(`Timed out after ${timeout}ms waiting for ${conditionMet ? 'network idle' : `${what}${gone ? ' to disappear' : ''}`}${still.length ? `. Still pending: ${still.join(' | ')}; pass ignore=<url text> to skip pollers` : ''}`);
        }
        await new Promise((res) => setTimeout(res, 150));
      }
    },
  },
];
