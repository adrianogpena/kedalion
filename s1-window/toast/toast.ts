// bun toast/toast.ts: installs a scratch shortcut with AUMID Kedalion.Spike (+ AppUserModelId key), raises one toast, uninstalls.
// Scratch names only (same as s3/names.ts); nothing named `kedalion` or `Kedalion.Notifications` is touched.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { writeShortcut } from './win.ts';

const AUMID = 'Kedalion.Spike';
const NAME = 'Kedalion Spike';
const aumidKey = `HKCU\\Software\\Classes\\AppUserModelId\\${AUMID}`;
const conhost = join(process.env.SystemRoot!, 'System32', 'conhost.exe');
const shortcuts = [join(homedir(), 'Desktop', `${NAME}.lnk`), join(process.env.APPDATA!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${NAME}.lnk`)];
const reg = (...a: string[]) => Bun.spawnSync(['reg.exe', ...a], { windowsHide: true }).exitCode;
const ps = (script: string) => {
  const r = Bun.spawnSync(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true });
  return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
};

const preexisting = { key: reg('query', aumidKey) === 0, links: shortcuts.map(existsSync) };
if (preexisting.key || preexisting.links.some(Boolean)) {
  writeFileSync(join(dirname(import.meta.dir), 'phase-toast.json'), JSON.stringify({ error: 'scratch registration already present, not touching it', preexisting }, null, 1));
  process.exit(3);
}

const out: Record<string, unknown> = { aumid: AUMID };
try {
  reg('add', aumidKey, '/v', 'DisplayName', '/d', NAME, '/f');
  for (const f of shortcuts) writeShortcut(f, { target: conhost, args: `--headless "${process.execPath}" "${join(import.meta.dir, 'toast.ts')}"`, icon: process.execPath, aumid: AUMID, cwd: import.meta.dir });
  out.installed = true;
  const apps = ps(`Get-StartApps | Where-Object { $_.AppID -eq '${AUMID}' } | ForEach-Object { $_.Name + '|' + $_.AppID }`);
  out.getStartApps = apps.out;
  const xml = `<toast duration="short"><visual><binding template="ToastGeneric"><text>${NAME}: S1 toast</text><text>Spike toast from a shortcut with AppUserModelId</text></binding></visual></toast>`;
  const shown = ps(`
$ErrorActionPreference='Stop'
$null=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
$null=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
$n=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${AUMID}')
$d=New-Object Windows.Data.Xml.Dom.XmlDocument; $d.LoadXml('${xml}')
$t=[Windows.UI.Notifications.ToastNotification]::new($d)
$n.Show($t)
'setting=' + $n.Setting + ' shown'`);
  out.toast = shown;
  await Bun.sleep(2500);
} catch (err) {
  out.error = String(err);
} finally {
  for (const f of shortcuts) rmSync(f, { force: true });
  reg('delete', aumidKey, '/f');
  out.removed = { key: reg('query', aumidKey) !== 0, links: shortcuts.map((f) => !existsSync(f)) };
  out.startAppsAfter = ps(`(Get-StartApps | Where-Object { $_.AppID -eq '${AUMID}' } | Measure-Object).Count`).out;
}
writeFileSync(join(dirname(import.meta.dir), 'phase-toast.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
