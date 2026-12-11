import { join } from "node:path";
import { CHECKS } from "./doctor/checks";
import type { Check, DoctorPorts, Line } from "./doctor/ports";
import { realPorts } from "./doctor/real";

export function formatLine(line: Line): string {
  return `${line.status.padEnd(4)}  ${line.name}: ${line.text}`;
}

/** Runs every check in order, prints one line each and returns 1 only when a line is FAIL. Changes nothing. */
export async function runDoctor(ports: DoctorPorts, print: (line: string) => void, checks: Check[] = CHECKS): Promise<number> {
  let failed = false;
  for (const check of checks) {
    let line: Line;
    try {
      line = await check(ports);
    } catch (err) {
      line = { status: "FAIL", name: check.name || "check", text: `could not run: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (line.status === "FAIL") failed = true;
    print(formatLine(line));
  }
  return failed ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await runDoctor(realPorts(join(import.meta.dir, "..", "..", "..")), (line) => console.log(line)));
}
