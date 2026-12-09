import { expect, test } from "bun:test";
import { createRedactor } from "../src/redact";

test("masks vault values and in-memory secrets", () => {
  const r = createRedactor({ vaultValues: () => ["vault-secret-1"] });
  r.addSecret("mcp-token-abc");
  expect(r.redact("a vault-secret-1 b mcp-token-abc c")).toBe("a *** b *** c");
});

test("values under 6 characters are never masked", () => {
  const r = createRedactor({ vaultValues: () => ["abc"] });
  r.addSecret("12345");
  expect(r.redact("abc 12345 abc")).toBe("abc 12345 abc");
  expect(r.redact("abcdef")).toBe("abcdef");
  r.addSecret("123456");
  expect(r.redact("x 123456 x")).toBe("x *** x");
});

test("token patterns", () => {
  const r = createRedactor();
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123";
  const out = r.redact(`ghp_abcdef123456 github_pat_ABC123_def456 xoxb-123-456-abc Bearer tok.en/1 ${jwt}`);
  expect(out).toBe("*** *** *** *** ***");
});

test("a secret crossing a chunk boundary is masked", () => {
  const r = createRedactor({ chunkSize: 100 });
  const secret = "SECRETVALUE-123";
  r.addSecret(secret);
  for (let offset = 90; offset <= 100; offset++) {
    const text = "x".repeat(offset) + secret + "y".repeat(300);
    const out = r.redact(text);
    expect(out).toBe("x".repeat(offset) + "***" + "y".repeat(300));
  }
});

test("large body is scanned whole", () => {
  const r = createRedactor();
  r.addSecret("topsecret!");
  const text = ("lorem ".repeat(20000) + "topsecret! ").repeat(3);
  expect(r.redact(text)).not.toContain("topsecret!");
});
