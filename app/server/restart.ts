// Restore relaunch (lifecycle.md L124, terminal.md L129): the quitting process starts the next one.

/** A compiled exe reports its entry script inside Bun's virtual drive; it must not be passed on. */
const VIRTUAL_ENTRY = /~BUN|\$bunfs/;

/**
 * The command of the next process: the own arguments plus `--restore-wait <pid>`. An older
 * `--restore-wait` is dropped, and `--open-url` too: beside it every other flag is ignored.
 */
export function relaunchArgv(execPath: string, argv: readonly string[], pid: number): string[] {
  const entry = argv[1] !== undefined && !VIRTUAL_ENTRY.test(argv[1]) ? [argv[1]] : [];
  const rest: string[] = [];
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--restore-wait" || argv[i] === "--open-url") i++;
    else rest.push(argv[i] as string);
  }
  return [execPath, ...entry, ...rest, "--restore-wait", String(pid)];
}
