import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLiveLimits, windowsOf } from './live-limits.ts';

test('windowsOf maps session to 5h and keeps the highest weekly window', () => {
  const w = windowsOf({ limits: [{ kind: 'session', percent: 40, resets_at: '2030-01-01T00:00:00Z' }, { kind: 'weekly_all', percent: 10 }, { kind: 'weekly_scoped', percent: 30 }] });
  expect(w.five_hour).toEqual({ used_percentage: 40, resets_at: 1893456000 });
  expect(w.seven_day?.used_percentage).toBe(30);
});

test('poll writes _live.json from the endpoint and backs off after a failure', async () => {
  const home = mkdtempSync(join(tmpdir(), 'live-'));
  const acc = join(home, '.claude');
  const usage = join(home, 'usage');
  require('node:fs').mkdirSync(acc);
  writeFileSync(join(acc, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't', expiresAt: Date.now() + 1e6 } }));
  let calls = 0;
  const ok = (async () => (calls++, new Response(JSON.stringify({ limits: [{ kind: 'session', percent: 55 }] })))) as unknown as typeof fetch;
  const live = createLiveLimits(() => usage, ok);
  expect(await live.poll([{ id: '.claude', dir: acc }])).toBe(1);
  expect(JSON.parse(readFileSync(join(usage, '.claude', '_live.json'), 'utf8')).rate_limits.five_hour.used_percentage).toBe(55);
  const bad = createLiveLimits(() => usage, (async () => (calls++, new Response('', { status: 429 }))) as unknown as typeof fetch);
  await bad.poll([{ id: '.claude', dir: acc }]);
  await bad.poll([{ id: '.claude', dir: acc }]);
  expect(calls).toBe(2);
});
