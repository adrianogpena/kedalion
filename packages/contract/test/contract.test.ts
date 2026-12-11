import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  AppError,
  buildConfigSchema,
  defaultsOf,
  parseConfig,
  readMeta,
  route,
  select,
  setting,
  settingsGroup,
  statusOf,
  streamEndLine,
  streamErrorLine,
  tool,
  toolJsonSchema,
  topic,
  validateArgs,
  generalGroup,
  DEFAULT_BODY_CAP,
} from '../src/index';

describe('errors', () => {
  test('status and json shape', () => {
    expect(statusOf('invalid')).toBe(400);
    expect(statusOf('forbidden')).toBe(403);
    expect(statusOf('notfound')).toBe(404);
    expect(statusOf('internal')).toBe(500);
    const e = new AppError('notfound', 'x', 'Missing.', { a: 1 }, { p: 2 });
    expect(e.toJSON()).toEqual({ kind: 'notfound', code: 'x', message: 'Missing.', detail: { a: 1 }, params: { p: 2 } });
  });
});

describe('zod strictness and metadata', () => {
  test('unknown key error has its path', () => {
    const r = z.strictObject({ a: z.strictObject({ b: z.number() }) }).safeParse({ a: { b: 1, c: 2 } });
    expect(r.success).toBe(false);
    if (!r.success) {
      const i = r.error.issues[0]!;
      expect(i.code).toBe('unrecognized_keys');
      expect([...i.path, ...(i.code === 'unrecognized_keys' ? i.keys : [])]).toEqual(['a', 'c']);
    }
  });

  test('metadata survives default and round trips', () => {
    const s = setting(z.number().int(), { label: 'Port', default: 5, needsRestart: true });
    expect(readMeta(s)).toEqual({ label: 'Port', default: 5, needsRestart: true });
    expect(s.parse(undefined)).toBe(5);
    const s2 = setting(z.boolean(), { label: 'Flag', default: false });
    expect(readMeta(s2)?.needsRestart).toBe(false);
    const g = settingsGroup('g', { s });
    expect(g.safeParse({ s: 1, x: 2 }).success).toBe(false);
    expect(readMeta(z.string())).toBeUndefined();
  });
});

describe('config', () => {
  test('defaults parse', () => {
    const schema = buildConfigSchema({});
    const d = defaultsOf(schema);
    expect(d.general).toEqual({ port: 27610, startScreen: 'dashboard', browser: '', logLevel: 'info' });
    expect(d.keyboard.chordTimeout).toBe(1500);
    expect(d.appearance).toEqual({
      depth: 'auto',
      nightShift: false,
      density: 'cozy',
      menuLabels: false,
      reduceMotion: 'auto',
      zoom: 1,
    });
    expect(d.keybindings).toEqual({});
    expect(d.links.openIn).toBe('internal');
    expect(d.links.scopes['panel:tickets']).toBe('external');
    expect(d.links.scopes['view:dashboard']).toBe('external');
    expect(parseConfig({}).ok).toBe(true);
  });

  test('module groups compose', () => {
    const schema = buildConfigSchema({ terminal: settingsGroup('terminal', { fontSize: setting(z.number(), { label: 'Font', default: 14 }) }) });
    expect(defaultsOf(schema).terminal.fontSize).toBe(14);
    expect(parseConfig({ terminal: { fontSize: 'x' } }, schema).ok).toBe(false);
  });

  test('bad port rejected with path', () => {
    const r = parseConfig({ general: { port: 80 } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.path).toBe('general.port');
  });

  test('unknown key rejected with path', () => {
    const r = parseConfig({ general: { nope: 1 } });
    expect(r).toMatchObject({ ok: false, path: 'general.nope' });
    expect(parseConfig({ nope: 1 })).toMatchObject({ ok: false, path: 'nope' });
  });

  test('bad links key rejected with path', () => {
    const r = parseConfig({ links: { scopes: { 'Bad Key': 'internal' } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.path.startsWith('links.scopes')).toBe(true);
    expect(parseConfig({ links: { scopes: { 'panel:x': 'maybe' } } }).ok).toBe(false);
    expect(parseConfig({ links: { scopes: { 'panel:x': 'internal' } } }).ok).toBe(true);
  });

  test('general.browser', () => {
    for (const v of ['', 'edge', 'chrome', 'firefox', 'C:\\Apps\\b.exe', '/usr/bin/firefox']) {
      expect(generalGroup.safeParse({ browser: v }).success).toBe(true);
    }
    for (const v of ['safari', 'C:\\Apps\\b.cmd', 'relative/b.exe']) {
      const r = generalGroup.safeParse({ browser: v });
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]!.message).toBe('Choose edge, chrome, firefox or an absolute program path.');
    }
  });

  test('keybindings', () => {
    expect(parseConfig({ keybindings: { 'a.b': ['ctrl+k'], c: [] } }).ok).toBe(true);
    expect(parseConfig({ keybindings: { a: 'x' } }).ok).toBe(false);
  });
});

describe('rpc', () => {
  test('route path, cap and stream lines', () => {
    const r = route({ id: 'a.b.c', input: z.strictObject({}), output: z.strictObject({}) });
    expect(r.path).toBe('/api/a.b.c');
    expect(r.bodyCap).toBe(DEFAULT_BODY_CAP);
    const s = route({ id: 'x.y', input: z.strictObject({}), output: z.null(), stream: z.number(), bodyCap: 5 });
    expect(s.bodyCap).toBe(5);
    const u = route({ id: 'session', input: z.strictObject({}), output: z.null(), unauthenticated: { path: '/api/session' } });
    expect(u.path).toBe('/api/session');
    expect(() => route({ id: 'bad id', input: z.null(), output: z.null() })).toThrow();
    expect(route({ id: 'dashboard.github-prs.pr', input: z.null(), output: z.null() }).id).toBe('dashboard.github-prs.pr');
    expect(() => route({ id: 'a.-b', input: z.null(), output: z.null() })).toThrow();
  });

  test('stream end and error lines', () => {
    expect(streamEndLine.safeParse({ $end: true }).success).toBe(true);
    expect(streamEndLine.safeParse({ $end: false }).success).toBe(false);
    expect(streamErrorLine.safeParse({ $error: { kind: 'internal', code: 'raw', message: 'm' } }).success).toBe(true);
    expect(streamErrorLine.safeParse({ $error: { kind: 'bad', code: 'c', message: 'm' } }).success).toBe(false);
  });
});

describe('topics', () => {
  test('param flag', () => {
    expect(topic('a', z.null()).param).toBe(false);
    expect(topic('agents.trace', z.null(), { param: true }).param).toBe(true);
  });
});

describe('tool', () => {
  const t = tool<{ n: number }, z.ZodObject<{ q: z.ZodString; limit: z.ZodOptional<z.ZodNumber> }>>({
    name: 'search',
    title: 'Search',
    description: 'Search things.',
    input: z.object({ q: z.string(), limit: z.number().optional() }),
    annotations: { readOnlyHint: true },
    handler: (ctx, a) => ctx.n + a.q.length,
  });

  test('json schema is closed', () => {
    const js = toolJsonSchema(t);
    expect(js.additionalProperties).toBe(false);
    expect(js.required).toEqual(['q']);
  });

  test('validateArgs', () => {
    expect(validateArgs(t, { q: 'a' })).toEqual({ ok: true, args: { q: 'a' } });
    const bad = validateArgs(t, { q: 'a', z: 1 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe('invalid_args');
      expect(bad.message).toBe('Unknown argument z. Valid: q, limit');
    }
    expect(validateArgs(t, {}).ok).toBe(false);
  });
});

describe('json-path', () => {
  const v = { a: { b: [{ c: 1 }, { c: 2 }] }, n: null, s: 'x', 'k-1': 5 };
  const cases: [string, unknown][] = [
    ['$', v],
    ['a', v.a],
    ['$.a', v.a],
    ['a.b[1].c', 2],
    ['$.a.b[0]', { c: 1 }],
    ['a.b[5]', undefined],
    ['a.b[0].c.d', undefined],
    ['n.x', undefined],
    ['s.length', undefined],
    ['missing', undefined],
    ['a.b.c', undefined],
    ['k-1', 5],
    ['toString', undefined],
  ];
  for (const [p, want] of cases) {
    test(`select ${p}`, () => expect(select(v, p)).toEqual(want));
  }
  test('array root', () => expect(select([[1, 2]], '$[0][1]')).toBe(2));
  for (const p of ['', '.', 'a.', 'a..b', 'a[-1]', 'a[*]', 'a[?(@.x)]', 'a["b"]', 'a[1', 'a]', '$.', 'a.[0]', '$a']) {
    test(`bad path ${JSON.stringify(p)}`, () => {
      try {
        select(v, p);
        throw new Error('no throw');
      } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        expect((e as AppError).code).toBe('badPath');
        expect((e as AppError).kind).toBe('invalid');
      }
    });
  }
});
