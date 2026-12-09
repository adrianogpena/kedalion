import { killTree } from "../process";

export interface Toast {
  title: string;
  body: string;
  /** URI Windows opens when the toast is clicked; empty = no click target. */
  launch: string;
  /** Absolute path of a PNG shown as the toast logo. */
  icon?: string;
}

export interface Toaster {
  show(toast: Toast): void;
  /** True after 3 host deaths within 60 s: no more toasts until the app restarts. */
  stopped(): boolean;
  /** Ends stdin, waits 5 s, kills the tree; resolves with the exit code (null if none was running or it was killed). */
  close(): Promise<number | null>;
}

export const APP_ID = "Kedalion.Notifications";
export const APP_NAME = "Kedalion";

const noopToaster: Toaster = { show() {}, stopped: () => false, close: async () => null };

function xmlEscape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** `file:///C:/dir/a%20b.png` for an absolute path. */
export function fileUri(path: string): string {
  const slashed = path.replace(/\\/g, "/");
  return `file:///${encodeURI(slashed.replace(/^\/+/, "")).replace(/[#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/** activationType="protocol": Windows opens `launch` itself. Body omitted when empty. */
export function toastXml(toast: Toast): string {
  const body = toast.body === "" ? "" : `<text>${xmlEscape(toast.body)}</text>`;
  const image = toast.icon ? `<image placement="appLogoOverride" src="${xmlEscape(fileUri(toast.icon))}"/>` : "";
  const launch = toast.launch === "" ? "" : ` launch="${xmlEscape(toast.launch)}"`;
  return (
    `<toast activationType="protocol"${launch}>` +
    `<visual><binding template="ToastGeneric">${image}<text>${xmlEscape(toast.title)}</text>${body}` +
    "</binding></visual></toast>"
  );
}

/** JSON with non-ASCII \u-escaped, so the console code page of the host can't mangle it. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** One stdin line for the host. */
export function toastLine(toast: Toast): string {
  return `${asciiJson({ xml: toastXml(toast) })}\n`;
}

// $ProgressPreference: module-loading progress would otherwise reach stderr as CLIXML.
export const HOST_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$key = 'HKCU:\\Software\\Classes\\AppUserModelId\\${APP_ID}'
if (-not (Test-Path $key)) { $null = New-Item -Path $key -Force }
Set-ItemProperty -Path $key -Name DisplayName -Value '${APP_NAME}'
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP_ID}')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  try {
    $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
    $doc.LoadXml(($line | ConvertFrom-Json).xml)
    $notifier.Show([Windows.UI.Notifications.ToastNotification]::new($doc))
  } catch {
    [Console]::Error.WriteLine($_.Exception.Message)
  }
}
`;

export interface ToastProcess {
  pid: number;
  write(line: string): void;
  end(): void;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
}

export type ToastSpawn = () => ToastProcess;

/** Windows PowerShell 5.1 (PowerShell 7 dropped WinRT projection), hidden, the script in -EncodedCommand so stdin carries the toasts. */
const spawnHost: ToastSpawn = () => {
  const encoded = Buffer.from(HOST_SCRIPT, "utf16le").toString("base64");
  const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    stdin: "pipe",
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  });
  return {
    pid: proc.pid,
    write(line) {
      proc.stdin.write(line);
      proc.stdin.flush();
    },
    end: () => void proc.stdin.end(),
    stderr: proc.stderr,
    exited: proc.exited,
  };
};

async function forEachLine(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of stream) {
    buffered += decoder.decode(chunk, { stream: true });
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? "";
    for (const line of lines) if (line.trim() !== "") onLine(line.trim());
  }
  if (buffered.trim() !== "") onLine(buffered.trim());
}

export interface ToasterOptions {
  spawn?: ToastSpawn;
  onError?: (msg: string) => void;
  now?: () => number;
  platform?: NodeJS.Platform;
}

interface Running {
  proc: ToastProcess;
  done: Promise<number>;
}

const MAX_DEATHS = 3;
const DEATH_WINDOW_MS = 60_000;

/**
 * One hidden PowerShell host, started on the first toast and restarted after death; 3 deaths within
 * 60 s stop it for good. Off Windows (without `spawn`) it does nothing.
 */
export function createToaster(opts: ToasterOptions = {}): Toaster {
  if (!opts.spawn && (opts.platform ?? process.platform) !== "win32") return noopToaster;
  const spawn = opts.spawn ?? spawnHost;
  const onError = opts.onError ?? ((msg) => console.error(`toast: ${msg}`));
  const now = opts.now ?? Date.now;
  let current: Running | null = null;
  let closing = false;
  let givenUp = false;
  const deaths: number[] = [];

  const recordDeath = () => {
    const t = now();
    deaths.push(t);
    while (deaths.length && t - deaths[0]! > DEATH_WINDOW_MS) deaths.shift();
    if (deaths.length >= MAX_DEATHS) givenUp = true;
  };

  const start = (): Running => {
    const proc = spawn();
    const errors = forEachLine(proc.stderr, (line) => onError(line)).catch(() => {});
    const entry: Running = { proc, done: Promise.resolve(0) };
    entry.done = Promise.all([proc.exited, errors]).then(([code]) => {
      if (current === entry) {
        current = null;
        if (!closing) recordDeath();
      }
      if (code !== 0) onError(`host exited with code ${code}`);
      return code;
    });
    current = entry;
    return entry;
  };

  return {
    show(toast) {
      if (givenUp) return;
      const line = toastLine(toast);
      try {
        (current ?? start()).proc.write(line);
      } catch {
        // The host died between toasts and its exit is not observed yet.
        if (current) {
          current = null;
          recordDeath();
        }
        if (givenUp) return;
        try {
          start().proc.write(line);
        } catch (err) {
          current = null;
          recordDeath();
          onError(`host unavailable: ${(err as Error).message}`);
        }
      }
    },
    stopped: () => givenUp,
    async close() {
      closing = true;
      const entry = current;
      if (!entry) return null;
      current = null;
      entry.proc.end();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(resolve, 5000, null);
      });
      const code = await Promise.race([entry.done, timeout]);
      clearTimeout(timer);
      if (code === null) killTree(entry.proc.pid);
      return code;
    },
  };
}
