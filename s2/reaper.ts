// Holds the read end of a pipe to the app. Lines: "add <pgid>" / "del <pgid>". EOF = the app is gone.
import { appendFileSync } from 'node:fs';

const log = (m: string) => appendFileSync(process.argv[2]!, `${Date.now()} ${m}\n`);
for (const s of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) process.on(s, () => {});

const groups = new Set<number>();
let rest = '';
log(`start pid=${process.pid}`);
for await (const chunk of Bun.stdin.stream()) {
  rest += new TextDecoder().decode(chunk);
  const lines = rest.split('\n');
  rest = lines.pop()!;
  for (const line of lines) {
    const [verb, id] = line.split(' ');
    const pgid = Number(id);
    if (!Number.isInteger(pgid) || pgid <= 1) continue;
    if (verb === 'add') groups.add(pgid);
    else groups.delete(pgid);
    log(line);
  }
}
log('eof');
for (const pgid of groups) {
  try {
    process.kill(-pgid, 'SIGKILL');
    log(`killed ${pgid}`);
  } catch (e) {
    log(`kill ${pgid}: ${(e as NodeJS.ErrnoException).code}`);
  }
}
