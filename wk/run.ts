// Driver: starts the app (window + server), waits for the result file, kills the app.
// Usage: bun run.ts <name>   (name = darwin | dryrun) -> result-<name>.json
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const name = process.argv[2] ?? process.platform;
const home = join(import.meta.dir, '.home');
rmSync(home, { recursive: true, force: true });
mkdirSync(home, { recursive: true });

const app = Bun.spawn([process.execPath, join(import.meta.dir, 'main.ts'), home], {
  env: { ...process.env, WK_NAME: name },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const resultFile = join(home, 'result.json');
const deadline = Date.now() + 600_000;
while (!existsSync(resultFile) && Date.now() < deadline && app.exitCode === null) await Bun.sleep(500);
await Bun.sleep(300);
const result = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : { name, error: 'no result', exitCode: app.exitCode };
if (process.platform === 'darwin') {
  const sh = (cmd: string[]) => Bun.spawnSync(cmd).stdout.toString().trim();
  result.macos = { productVersion: sh(['sw_vers', '-productVersion']), build: sh(['sw_vers', '-buildVersion']) };
}
result.bun = Bun.version;
writeFileSync(join(import.meta.dir, `result-${name}.json`), JSON.stringify(result, null, 1));
app.kill();
console.log(`wrote result-${name}.json`, result.error ?? 'ok');
process.exit(result.error ? 1 : 0);
