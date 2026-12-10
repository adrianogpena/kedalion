import type { FrameMeta } from "./screencast";

/** Buffered bytes at or above which a viewer's socket counts as congested. */
export const HIGH_BUFFER = 256 * 1024;
export const QUALITY_START = 80;
export const QUALITY_MIN = 30;
export const QUALITY_STEP = 10;

export interface FrameSink {
  /** Offers the newest frame; it is sent at once, or kept as the only pending one while the buffer is high. */
  push(base64Jpeg: string, meta: FrameMeta): void;
  /** Current JPEG quality the screencast should use for this viewer. */
  quality(): number;
  /** Sends the pending frame when the buffer has drained; call it when the socket drains or on a timer. */
  flush(): void;
}

/**
 * Per-viewer frame pacing. Frames go out as `u32 big-endian sequence` + JPEG bytes. While `bufferedAmount()` is at or above
 * HIGH_BUFFER only the newest frame is kept (older pending ones are dropped) and the quality drops one step (min 30);
 * once the buffer is below half of HIGH_BUFFER the quality rises one step per frame (max 80) and the pending frame is sent.
 */
export function createFrameSink(send: (data: Uint8Array, seq: number) => void, bufferedAmount: () => number): FrameSink {
  let seq = 0;
  let q = QUALITY_START;
  let pending: string | undefined;

  const emit = (base64: string) => {
    const jpeg = Buffer.from(base64, "base64");
    const out = new Uint8Array(4 + jpeg.length);
    const n = ++seq >>> 0;
    new DataView(out.buffer).setUint32(0, n, false);
    out.set(jpeg, 4);
    send(out, n);
  };

  const flush = () => {
    const buffered = bufferedAmount();
    if (buffered < HIGH_BUFFER / 2) q = Math.min(QUALITY_START, q + QUALITY_STEP);
    if (pending === undefined || buffered >= HIGH_BUFFER) return;
    const next = pending;
    pending = undefined;
    emit(next);
  };

  return {
    push(base64Jpeg) {
      const buffered = bufferedAmount();
      if (buffered >= HIGH_BUFFER) {
        q = Math.max(QUALITY_MIN, q - QUALITY_STEP);
        pending = base64Jpeg;
        return;
      }
      if (buffered < HIGH_BUFFER / 2) q = Math.min(QUALITY_START, q + QUALITY_STEP);
      pending = undefined;
      emit(base64Jpeg);
    },
    quality: () => q,
    flush,
  };
}
