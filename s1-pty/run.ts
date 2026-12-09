// Composes the four parts and writes result.json + result.md. Run: bun run.ts [--no-oracle]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPty } from './pty';
import { runDpapi } from './dpapi';
import { runJob } from './job';
import { runOracle } from './oracle';

const skipOracle = process.argv.includes('--no-oracle');
const pty = await runPty();
const dpapi = runDpapi();
const job = await runJob();
const oracle = skipOracle ? { pass: null, ran: false, note: 'not run (R1)' } : await runOracle();

const result = { bun: Bun.version, date: new Date().toISOString(), pty, dpapi, job, oracle };
writeFileSync(join(import.meta.dir, 'result.json'), JSON.stringify(result, null, 1));

const row = (b: boolean | null) => (b === null ? 'not run' : b ? 'PASS' : 'FAIL');
const md = [
  '# S1 pty / FFI / oracledb',
  `Bun ${Bun.version}, ${result.date}`,
  '',
  '| criterion | result |',
  '| --- | --- |',
  `| 10 ConPTY sessions: exit code, resize, echo | ${row(pty.pass)} |`,
  `| claude interactive session: 2 resizes, kill | ${pty.claude.ran ? row((pty.claude as any).killOk && (pty.claude as any).aliveAfterResizes) : 'not run: ' + (pty.claude as any).reason} |`,
  `| DPAPI round trip (bun:ffi) | ${row(dpapi.pass)} |`,
  `| Job Object kills the tree; control leaves it | ${row(job.pass)} |`,
  `| oracledb thin connect | ${row(oracle.pass)} ${(oracle as any).error ?? (oracle as any).note ?? ''} |`,
  '',
  '## pty sessions',
  '| # | exit (expected) | size (expected) | echo | ms |',
  '| --- | --- | --- | --- | --- |',
  ...pty.sessions.map((s) => `| ${s.session} | ${s.exit} (${s.expectedExit}) | ${s.size} (${s.expectedSize}) | ${s.echoOk} | ${s.ms} |`),
  '',
  `claude: ${JSON.stringify(pty.claude)}`,
  '',
  '## Not measured',
  '- No 24 h run (g8 composes these parts into the soak); no pty throughput; claude session was not driven past start-up.',
  '',
].join('\n');
writeFileSync(join(import.meta.dir, 'result.md'), md);
console.log(md);
process.exit(0);
