/**
 * Pane sizes of a split (explorer.md L167). Pure functions over fractions of the container (summing
 * to 1); pixel minimums are applied against the current container size.
 */

export const SPLIT_MIN_PX = 160;

const minOf = (minPx: number[], i: number) => Math.max(0, minPx[i] ?? SPLIT_MIN_PX);

function equal(n: number): number[] {
  return Array.from({ length: n }, () => 1 / n);
}

function normalize(sizes: number[]): number[] {
  const valid = sizes.map((s) => (Number.isFinite(s) && s > 0 ? s : 0));
  const sum = valid.reduce((a, b) => a + b, 0);
  return sum > 0 ? valid.map((s) => s / sum) : equal(sizes.length);
}

/**
 * Fractions summing to 1 where each pane is at least its minimum. Panes below their minimum get
 * it; the others shrink in proportion. Minimums adding up to more than the total → sizes
 * proportional to the minimums.
 */
export function clampSizes(sizes: number[], minPx: number[], totalPx: number): number[] {
  if (sizes.length === 0) return sizes;
  const out = normalize(sizes);
  const result = () => (out.every((s, i) => s === sizes[i]) ? sizes : out);
  if (!(totalPx > 0)) return result();
  const mins = out.map((_, i) => minOf(minPx, i) / totalPx);
  const minSum = mins.reduce((a, b) => a + b, 0);
  if (minSum >= 1) return mins.map((m) => m / minSum);

  // Pin the panes below their minimum, spread the rest over the others; repeat until none is below.
  const pinned = new Set<number>();
  for (;;) {
    if (!pinned.size && out.every((s, i) => s >= mins[i]! - 1e-9)) return result();
    const free = 1 - [...pinned].reduce((a, i) => a + mins[i]!, 0);
    const others = out.map((_, i) => i).filter((i) => !pinned.has(i));
    const otherSum = others.reduce((a, i) => a + out[i]!, 0);
    for (const i of pinned) out[i] = mins[i]!;
    for (const i of others) out[i] = otherSum > 0 ? (out[i]! / otherSum) * free : free / others.length;
    const below = others.filter((i) => out[i]! < mins[i]! - 1e-9);
    if (!below.length) return out;
    for (const i of below) pinned.add(i);
  }
}

/**
 * Moves the divider after pane `index` by `deltaPx`: only the two neighbours change, and neither
 * goes below its minimum.
 */
export function dragDivider(sizes: number[], index: number, deltaPx: number, totalPx: number, minPx: number[]): number[] {
  if (index < 0 || index >= sizes.length - 1 || !(totalPx > 0)) return sizes;
  const a = sizes[index]!;
  const b = sizes[index + 1]!;
  const lo = minOf(minPx, index) / totalPx - a;
  const hi = b - minOf(minPx, index + 1) / totalPx;
  if (lo > hi) return sizes;
  const d = Math.min(hi, Math.max(lo, deltaPx / totalPx));
  if (d === 0) return sizes;
  const out = sizes.slice();
  out[index] = a + d;
  out[index + 1] = b - d;
  return out;
}
