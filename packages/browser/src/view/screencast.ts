import { createFrameSink, startScreencast, type FrameMeta, type FrameSink, type ScreencastSize } from "@kedalion/cdp";
import type { BrowserService } from "../types";

export interface HubViewport {
  w: number;
  h: number;
  dpr: number;
}

/** What the hub reads from one viewer; `state()` is read at every `sync`. */
export interface HubViewer {
  send(data: Uint8Array, seq: number): void;
  bufferedAmount(): number;
  state(): { tab: string | undefined; visible: boolean; viewport: HubViewport | undefined };
}

export interface HubHandle {
  /** The viewer's tab, viewport or visibility changed: restart the cast when its size or tab changed. */
  refresh(): void;
  /** The socket drained: send the pending frame. */
  drain(): void;
  detach(): void;
}

export interface ScreencastHub {
  attach(viewer: HubViewer): HubHandle;
  /** Restarts the casts after a registry or emulation change. */
  sync(): void;
  /** Number of running casts (tests). */
  casts(): number;
  close(): void;
}

interface Member {
  viewer: HubViewer;
  sink: FrameSink;
  touched: number;
}

interface Cast {
  tab: string;
  key: string;
  size: ScreencastSize;
  stop: () => void;
  quality: number;
  send(quality: number): void;
}

const sizeKey = (s: ScreencastSize) => `${s.width}x${s.height}x${s.dpr}x${s.mobile ? 1 : 0}`;

/**
 * One JPEG screencast per shown tab, shared by the viewers of that tab. Only visible viewers with a viewport count; no viewer, no cast.
 * Size = the emulated size when the tab has one, else the viewport of the viewer that changed last. Quality = the lowest of the viewers' sinks.
 */
export function createScreencastHub(service: () => BrowserService): ScreencastHub {
  const members = new Set<Member>();
  const casts = new Map<string, Cast>();
  let clock = 0;

  const stopCast = (tab: string) => {
    casts.get(tab)?.stop();
    casts.delete(tab);
  };

  function startCast(tab: string, size: ScreencastSize): void {
    const svc = service();
    let session;
    try {
      session = svc.session(tab);
    } catch {
      return;
    }
    const cast: Cast = {
      tab,
      key: sizeKey(size),
      size,
      quality: 80,
      stop: () => undefined,
      send(quality) {
        cast.quality = quality;
        void session
          .send("Page.startScreencast", {
            format: "jpeg",
            quality,
            maxWidth: Math.round(size.width * size.dpr),
            maxHeight: Math.round(size.height * size.dpr),
            everyNthFrame: 1,
          })
          .catch(() => undefined);
      },
    };
    cast.stop = startScreencast(session, size, (data: string, meta: FrameMeta) => {
      const current = [...members].filter((m) => {
        const s = m.viewer.state();
        return s.tab === tab && s.visible;
      });
      for (const m of current) m.sink.push(data, meta);
      const q = Math.min(80, ...current.map((m) => m.sink.quality()));
      if (current.length && q !== cast.quality) cast.send(q);
    });
    cast.quality = 80;
    casts.set(tab, cast);
  }

  function sync(): void {
    const svc = service();
    const byTab = new Map<string, Member[]>();
    for (const m of members) {
      const s = m.viewer.state();
      if (!s.tab || !s.visible || !s.viewport) continue;
      const list = byTab.get(s.tab) ?? [];
      list.push(m);
      byTab.set(s.tab, list);
    }
    for (const tab of [...casts.keys()]) if (!byTab.has(tab)) stopCast(tab);
    for (const [tab, group] of byTab) {
      const newest = group.reduce((a, b) => (b.touched > a.touched ? b : a));
      const vp = newest.viewer.state().viewport!;
      let emu: ReturnType<BrowserService["emulation"]> = null;
      try {
        emu = svc.emulation(tab);
      } catch {
        emu = null;
      }
      const size: ScreencastSize =
        emu?.width && emu.height
          ? { width: emu.width, height: emu.height, dpr: emu.dpr ?? 1, mobile: !!emu.mobile }
          : { width: vp.w, height: vp.h, dpr: vp.dpr };
      const existing = casts.get(tab);
      if (existing && existing.key === sizeKey(size)) continue;
      stopCast(tab);
      startCast(tab, size);
    }
  }

  return {
    attach(viewer) {
      const member: Member = { viewer, sink: createFrameSink((d, seq) => viewer.send(d, seq), () => viewer.bufferedAmount()), touched: 0 };
      members.add(member);
      return {
        refresh() {
          member.touched = ++clock;
          sync();
        },
        drain: () => member.sink.flush(),
        detach() {
          members.delete(member);
          sync();
        },
      };
    },
    sync,
    casts: () => casts.size,
    close() {
      members.clear();
      for (const tab of [...casts.keys()]) stopCast(tab);
    },
  };
}
