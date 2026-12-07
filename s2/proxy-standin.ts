// Stand-in for `kubectl proxy`: a long-lived loopback server that ignores SIGHUP and SIGTERM.
for (const s of ['SIGHUP', 'SIGTERM'] as const) process.on(s, () => {});
Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
