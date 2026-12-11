export type Osc133 = { kind: "A" | "B" | "C" } | { kind: "D"; code: number | null };

/** OSC 133 payload (`A`, `B`, `C`, `D[;code]`, extra params ignored); null for anything else. */
export function parseOsc133(data: string): Osc133 | null {
  const [kind, arg] = data.split(";");
  if (kind === "A" || kind === "B" || kind === "C") return { kind };
  if (kind === "D") {
    if (arg === undefined || arg === "") return { kind: "D", code: null };
    return /^-?\d+$/.test(arg) ? { kind: "D", code: Number(arg) } : { kind: "D", code: null };
  }
  return null;
}

/** Tracks whether a command runs, from OSC 133 marks. */
export function createRunState(onChange: (running: boolean, code?: number | null) => void): {
  feed(mark: Osc133): void;
  running(): boolean;
  reset(): void;
} {
  let running = false;
  return {
    feed(mark) {
      if (mark.kind === "C" && !running) {
        running = true;
        onChange(true);
      } else if (mark.kind === "D" && running) {
        running = false;
        onChange(false, mark.code);
      } else if (mark.kind === "A" && running) {
        running = false;
        onChange(false);
      }
    },
    running: () => running,
    reset() {
      running = false;
    },
  };
}

/** Only http and https links open. */
export function isOpenableLink(uri: string): boolean {
  return /^https?:\/\//i.test(uri);
}
