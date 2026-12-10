import SevenZip from "7z-wasm";

export interface SevenZipJob {
  args: string[];
  /** Emscripten mount point -> host folder, mounted through NODEFS. */
  mounts: Record<string, string>;
  cwd?: string;
  /** Caps the kept `Path = ` lines of a listing. */
  maxPaths?: number;
}

export interface SevenZipResult {
  out: string[];
  err: string[];
  code: number;
  capped?: boolean;
}

declare const self: Worker;

/** One 7z run per Worker: the caller posts a job, reads the result and terminates the Worker. */
async function run({ args, mounts, cwd, maxPaths }: SevenZipJob): Promise<SevenZipResult> {
  const out: string[] = [];
  const err: string[] = [];
  let paths = 0;
  let capped = false;
  const print = (s: string) => {
    if (capped) return;
    if (maxPaths !== undefined && s.includes("Path = ") && ++paths > maxPaths) {
      capped = true;
      return;
    }
    out.push(s);
  };
  const m = await SevenZip({
    print,
    printErr: (s: string) => {
      if (err.length < 1000) err.push(s);
    },
  });
  for (const [point, root] of Object.entries(mounts)) {
    m.FS.mkdir(point);
    m.FS.mount(m.NODEFS, { root }, point);
  }
  if (cwd) m.FS.chdir(cwd);
  let code = 0;
  try {
    m.callMain(args);
  } catch (e) {
    code = (e as { status?: number }).status ?? 1;
  }
  return capped ? { out, err, code, capped } : { out, err, code };
}

self.onmessage = async (e: MessageEvent<SevenZipJob>) => {
  try {
    self.postMessage(await run(e.data));
  } catch (err) {
    self.postMessage({ error: (err as Error).message ?? String(err) });
  }
};
