// macOS Keychain through the `security` CLI. The value never goes on argv: `security -i` reads the
// command from stdin, with the value as hex text (no quoting needed); reads hex-decode.

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Exec = (argv: string[], input?: string) => Promise<ExecResult>;

export const defaultExec: Exec = async (argv, input) => {
  const proc = Bun.spawn(argv, { stdin: input === undefined ? "ignore" : Buffer.from(input, "utf8"), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
};

export interface Keychain {
  available(): boolean;
  /** Throws Error(stderr) when `security` fails. */
  set(ref: string, value: string): Promise<void>;
  get(ref: string): Promise<string | undefined>;
  remove(ref: string): Promise<void>;
}

export function keychain(service = "kedalion", exec: Exec = defaultExec): Keychain {
  return {
    available: () => Bun.which("security") !== null,
    async set(ref, value) {
      const hex = Buffer.from(value, "utf8").toString("hex");
      const r = await exec(["security", "-i"], `add-generic-password -U -s ${service} -a "${ref}" -w ${hex || '""'}\n`);
      if (r.code !== 0) throw new Error(r.stderr.trim());
    },
    async get(ref) {
      const r = await exec(["security", "find-generic-password", "-s", service, "-a", ref, "-w"]);
      return r.code === 0 ? Buffer.from(r.stdout.trim(), "hex").toString("utf8") : undefined;
    },
    async remove(ref) {
      await exec(["security", "delete-generic-password", "-s", service, "-a", ref]);
    },
  };
}
