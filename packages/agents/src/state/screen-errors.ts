const SCREEN_ERROR_LINES = 25;

const RULES: RegExp[] = [
  /OAuth token has expired|Please run \/login|\b401\b.*(?:error|unauthorized|authentication)|(?:error|unauthorized|authentication).*\b401\b/i,
  /\b429\b.*(?:error|rate|limit|too many)|(?:error|rate limit|too many).*\b429\b/i,
  /overloaded/i,
  /API Error:?\s*\(?5\d\d\b|\b5\d\d\b.*(?:api error|internal server error|bad gateway|service unavailable|gateway timeout)|(?:api error|server error).*\b5\d\d\b/i,
];

/** The error message shown in the last 25 non-empty lines of a Claude screen (newest line wins, cut at 200 chars), or null. */
export function detectScreenError(lines: readonly string[]): string | null {
  const tail = lines.map((l) => l.trim()).filter((l) => l !== "").slice(-SCREEN_ERROR_LINES);
  for (let i = tail.length - 1; i >= 0; i--) {
    const line = tail[i]!;
    if (RULES.some((re) => re.test(line))) return line.slice(0, 200);
  }
  return null;
}
