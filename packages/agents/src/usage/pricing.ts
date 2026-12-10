import rows from "./pricing.json";

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  /** All cache writes (5m and 1h). */
  cacheWrite: number;
  /** The part of `cacheWrite` written with the 1-hour TTL (priced x2 instead of x1.25). */
  cacheWrite1h?: number;
}

export interface PriceRow {
  match: string;
  input: number;
  output: number;
  effective_from: string;
}

const table: { re: RegExp; row: PriceRow }[] = (rows as PriceRow[]).map((row) => ({ re: new RegExp(row.match), row }));

/** `claude-...` part of a model id, lower case (provider prefixes such as `us.anthropic.` skipped); undefined when it has none. */
export function normaliseModel(model: string | null | undefined): string | undefined {
  if (!model) return undefined;
  const id = model.toLowerCase();
  const at = id.indexOf("claude-");
  return at < 0 ? undefined : id.slice(at);
}

/** Price row of a model on a local day: first matching `match` in file order, then the greatest `effective_from` on or before the day. */
export function priceOf(model: string | null | undefined, day: string): PriceRow | undefined {
  const key = normaliseModel(model);
  if (!key) return undefined;
  const first = table.find((t) => t.re.test(key) && t.row.effective_from <= day);
  if (!first) return undefined;
  let best = first.row;
  for (const t of table) {
    if (t.row.match === best.match && t.row.effective_from <= day && t.row.effective_from > best.effective_from) best = t.row;
  }
  return best;
}

/** USD per kind of token of one message; undefined for an unpriced (unknown) model. */
export function cost(model: string, tokens: TokenCounts, day: string): TokenCounts | undefined {
  const p = priceOf(model, day);
  if (!p) return undefined;
  const oneHour = Math.min(tokens.cacheWrite1h ?? 0, tokens.cacheWrite);
  const w5 = (tokens.cacheWrite - oneHour) * p.input * 1.25;
  const w1 = oneHour * p.input * 2;
  return {
    input: (tokens.input * p.input) / 1e6,
    output: (tokens.output * p.output) / 1e6,
    cacheRead: (tokens.cacheRead * p.input * 0.1) / 1e6,
    cacheWrite: (w5 + w1) / 1e6,
  };
}

/** Total USD of one message; undefined when unpriced. */
export function costUsd(model: string | null | undefined, tokens: TokenCounts, day: string): number | undefined {
  const c = model ? cost(model, tokens, day) : undefined;
  return c ? c.input + c.output + c.cacheRead + c.cacheWrite : undefined;
}
