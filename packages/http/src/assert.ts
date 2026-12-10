import { select } from "@kedalion/contract/json-path";

export interface Expectations {
  expectStatus?: string;
  expectBody?: string;
  expectJson?: Record<string, unknown>;
}

export interface AssertResult {
  failed: string[];
  checks: number;
  /** `ASSERT PASS (n/n)` or `ASSERT FAIL (p/n passed): ...`; undefined without checks. */
  line?: string;
}

const cut = (v: unknown, n: number) => String(v).slice(0, n);

export function assert(expect: Expectations, res: { status: number }, text: string | undefined): AssertResult {
  const failed: string[] = [];
  let checks = 0;
  if (typeof expect.expectStatus === "string" && expect.expectStatus.trim()) {
    checks++;
    const ok = expect.expectStatus.split(",").some((part) => {
      const want = part.trim().toLowerCase();
      return /^\dxx$/.test(want) ? String(res.status)[0] === want[0] : Number(want) === res.status;
    });
    if (!ok) failed.push(`status ${res.status}, expected ${expect.expectStatus}`);
  }
  if (typeof expect.expectBody === "string") {
    checks++;
    if (!(text ?? "").includes(expect.expectBody)) failed.push(`body does not contain "${cut(expect.expectBody, 60)}"`);
  }
  if (expect.expectJson && typeof expect.expectJson === "object") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text ?? "");
    } catch {
      parsed = undefined;
    }
    for (const [path, want] of Object.entries(expect.expectJson)) {
      checks++;
      let got: unknown;
      try {
        got = parsed === undefined ? undefined : select(parsed, path);
      } catch {
        got = undefined;
      }
      if (got === undefined) failed.push(`${path} is missing, expected ${cut(want, 60)}`);
      else {
        const actual = typeof got === "object" && got !== null ? JSON.stringify(got) : String(got);
        if (actual !== String(want)) failed.push(`${path} is ${cut(actual, 60)}, expected ${cut(want, 60)}`);
      }
    }
  }
  const line = checks === 0 ? undefined : failed.length ? `ASSERT FAIL (${checks - failed.length}/${checks} passed): ${failed.join("; ")}` : `ASSERT PASS (${checks}/${checks})`;
  return { failed, checks, line };
}
