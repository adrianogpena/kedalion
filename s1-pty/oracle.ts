// Part 4: oracledb thin connect. Run: bun oracle.ts
// Reads the TEST_VWDE_PAL block at run time; never prints, logs or writes the password.
import { readFileSync } from 'node:fs';

const FILE = 'X:\\Source\\miles-core\\build\\local.podman.jdbc.build.properties';

function readBlock(): Record<string, string> {
  const lines = readFileSync(FILE, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === '# TEST_VWDE_PAL');
  const props: Record<string, string> = {};
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith('#')) break;
    const i = l.indexOf('=');
    if (i > 0) props[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return props;
}

export async function runOracle() {
  const t0 = performance.now();
  let conn: any;
  try {
    const p = readBlock();
    if (!p['podman.db.user'] || !p['podman.db.pass'] || !p['podman.db.host']) return { pass: false, ran: false, error: 'block TEST_VWDE_PAL incomplete' };
    const oracledb = (await import('oracledb')).default;
    const connectString = `${p['podman.db.host']}:${p['podman.db.port'] ?? 1521}/${p['podman.db.schema']}`;
    conn = await oracledb.getConnection({ user: p['podman.db.user'], password: p['podman.db.pass'], connectString });
    const r = await conn.execute('select 1 from dual');
    return {
      pass: r.rows?.[0]?.[0] === 1,
      ran: true,
      thin: oracledb.thin,
      oracledbVersion: oracledb.versionString,
      host: p['podman.db.host'],
      service: p['podman.db.schema'],
      row: r.rows?.[0]?.[0],
      ms: Math.round(performance.now() - t0),
    };
  } catch (e: any) {
    const msg = String(e?.message ?? e).replace(/password[^\s]*/gi, '<pw>');
    return { pass: false, ran: true, error: msg.slice(0, 300), ms: Math.round(performance.now() - t0) };
  } finally {
    try { await conn?.close(); } catch {}
  }
}

if (import.meta.main) {
  const r = await runOracle();
  console.log(JSON.stringify(r, null, 1));
  process.exit(0);
}
