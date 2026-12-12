import "../css/viewport.css";
import { setEmulation } from "@kedalion/nocturne/browser-viewport-frame.js";
import { effect } from "../../../ui/src/core/signal";
import { chordFromEvent, effectiveBindings } from "../../../ui/src/keys";
import type { BrowserCtx, ViewportHandle } from "../ctx";
import { viewportStrings as S } from "../strings/viewport";
import { BUTTONS, heldButton, isAppChord, keyMessage, mods, toPagePoint, wheelMessage, type InputMsg } from "./input";

export { isAppChord, keyMessage, toPagePoint, wheelMessage } from "./input";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/** Builds the whole `.nc-viewport`: a canvas painted from the screencast, with mouse, wheel, keys, IME and paste sent back as input. */
export function mountViewport(host: HTMLElement, ctx: BrowserCtx): ViewportHandle {
  const { store, stream } = ctx;

  const root = el("div", "nc-viewport", { tabindex: "0", "aria-label": S.label, "data-keys-own": "", "data-keys-allow": "*" });
  const notice = el("div", "nc-viewport-notice", { role: "status" });
  notice.hidden = true;
  const frame = el("div", "nc-viewport-frame");
  const page = el("div", "nc-viewport-page", { "aria-busy": "false" });
  const canvas = el("canvas", "br-canvas");
  const ime = el("textarea", "br-ime", { "aria-label": S.imeLabel, autocapitalize: "off", autocomplete: "off", spellcheck: "false", rows: "1" });
  const status = el("div", "br-streamstat", { role: "status" });
  status.hidden = true;
  const stage = el("div", "nc-viewport-stage");
  const pause = el("div", "nc-viewport-pause nc-tone-warn", { role: "status" });
  const dialog = el("div", "nc-viewport-dialog");
  for (const h of [stage, pause, dialog]) h.hidden = true;
  page.append(canvas);
  frame.append(page);
  root.append(notice, frame, ime, status, stage, pause, dialog);
  host.append(root);

  let disposed = false;
  const offs: Array<() => void> = [];
  const listen = <T extends EventTarget>(target: T, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions): void => {
    target.addEventListener(type, fn as EventListener, opts);
    offs.push(() => target.removeEventListener(type, fn as EventListener, opts));
  };
  const send = (msg: InputMsg): void => stream.send(msg);

  let viewport = { w: 1, h: 1 };
  const emulated = (): { w: number; h: number } | undefined => {
    const id = store.activeId.get();
    const emu = id === undefined ? undefined : store.emulation.get().get(id);
    return emu?.width && emu.height ? { w: emu.width, h: emu.height } : undefined;
  };
  const pageSize = (): { w: number; h: number } => emulated() ?? viewport;
  const point = (e: { clientX: number; clientY: number }): { x: number; y: number } => toPagePoint(e.clientX, e.clientY, canvas.getBoundingClientRect(), pageSize());

  offs.push(
    effect(() => {
      const id = store.activeId.get();
      const emu = id === undefined ? undefined : store.emulation.get().get(id);
      setEmulation(frame, emu?.width && emu.height ? { w: emu.width, h: emu.height, dpr: emu.dpr, mobile: emu.mobile } : null);
    }),
    effect(() => {
      page.setAttribute("aria-busy", store.activeTab.get()?.loading ? "true" : "false");
    }),
    effect(() => {
      const s = stream.state.get();
      status.hidden = s === "open";
      status.textContent = s === "connecting" ? S.connecting : s === "disconnected" ? S.disconnected : "";
    }),
  );

  const report = (): void => {
    const r = root.getBoundingClientRect();
    const w = Math.max(1, Math.round(root.clientWidth || r.width));
    const h = Math.max(1, Math.round(root.clientHeight || r.height));
    viewport = { w, h };
    stream.send({ type: "viewport", w, h, dpr: globalThis.devicePixelRatio || 1 });
  };
  report();
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(report);
    ro.observe(root);
    offs.push(() => ro.disconnect());
  }

  let lastVisible: boolean | undefined;
  const reportVisible = (): void => {
    const v = !disposed && document.visibilityState !== "hidden" && document.hasFocus();
    if (v === lastVisible) return;
    lastVisible = v;
    stream.send({ type: "visible", visible: v });
  };
  reportVisible();
  listen(window, "focus", reportVisible);
  listen(window, "blur", reportVisible);
  listen(document, "visibilitychange", reportVisible);

  let latest = 0;
  let pending: ImageBitmap | undefined;
  let drawFrame: number | undefined;
  const draw = (): void => {
    drawFrame = undefined;
    const bmp = pending;
    pending = undefined;
    if (!bmp) return;
    if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
      canvas.width = bmp.width;
      canvas.height = bmp.height;
    }
    canvas.getContext("2d")?.drawImage(bmp, 0, 0);
    bmp.close?.();
  };
  offs.push(
    stream.onFrame((jpeg) => {
      const n = ++latest;
      createImageBitmap(new Blob([jpeg as BlobPart], { type: "image/jpeg" })).then(
        (bmp) => {
          if (n !== latest || disposed) {
            bmp.close?.();
            return;
          }
          pending?.close?.();
          pending = bmp;
          drawFrame ??= requestAnimationFrame(draw);
        },
        () => {},
      );
    }),
  );
  offs.push(() => {
    latest++;
    if (drawFrame !== undefined) cancelAnimationFrame(drawFrame);
    pending?.close?.();
    pending = undefined;
  });

  offs.push(
    store.on("clipboard", (msg) => {
      void navigator.clipboard?.writeText(msg.text)?.catch(() => {});
    }),
  );

  let moveEvent: MouseEvent | undefined;
  let moveFrame: number | undefined;
  const sendMove = (): void => {
    moveFrame = undefined;
    const e = moveEvent;
    moveEvent = undefined;
    if (!e) return;
    send({ type: "input", event: { type: "mouse", action: "move", ...point(e), button: heldButton(e.buttons), modifiers: mods(e) } });
  };
  offs.push(() => {
    if (moveFrame !== undefined) cancelAnimationFrame(moveFrame);
    moveFrame = undefined;
    moveEvent = undefined;
  });

  listen(canvas, "contextmenu", (e: MouseEvent) => e.preventDefault());
  listen(canvas, "pointerdown", (e: PointerEvent) => {
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {}
  });
  const release = (e: PointerEvent): void => {
    try {
      if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    } catch {}
  };
  listen(canvas, "pointerup", release);
  listen(canvas, "pointercancel", release);
  const button = (action: "down" | "up", e: MouseEvent): void => {
    if (moveFrame !== undefined) {
      cancelAnimationFrame(moveFrame);
      sendMove();
    }
    if (action === "down") {
      e.preventDefault();
      if (e.button === 0) ime.focus();
    }
    send({ type: "input", event: { type: "mouse", action, ...point(e), button: BUTTONS[e.button] ?? "none", clickCount: Math.max(1, e.detail), modifiers: mods(e) } });
  };
  listen(canvas, "mousedown", (e: MouseEvent) => button("down", e));
  listen(canvas, "mouseup", (e: MouseEvent) => button("up", e));
  listen(canvas, "mousemove", (e: MouseEvent) => {
    moveEvent = e;
    moveFrame ??= requestAnimationFrame(sendMove);
  });
  listen(
    canvas,
    "wheel",
    (e: WheelEvent) => {
      e.preventDefault();
      const size = pageSize();
      send(wheelMessage(e, point(e), size.h));
    },
    { passive: false },
  );

  const forward = (action: "down" | "up", e: KeyboardEvent): void => {
    if (e.isComposing || e.key === "Process" || e.key === "Dead") return;
    if (isAppChord(chordFromEvent(e), effectiveBindings().get())) return;
    if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "v") return;
    e.preventDefault();
    send(keyMessage(action, e));
  };
  const sendText = (text: string): void => {
    if (text) send({ type: "input", event: { type: "text", text } });
  };
  listen(ime, "keydown", (e: KeyboardEvent) => forward("down", e));
  listen(ime, "keyup", (e: KeyboardEvent) => forward("up", e));
  listen(ime, "compositionend", (e: CompositionEvent) => {
    sendText(e.data);
    ime.value = "";
  });
  listen(ime, "paste", (e: ClipboardEvent) => {
    e.preventDefault();
    sendText(e.clipboardData?.getData("text/plain") ?? "");
  });
  listen(root, "focus", (e: FocusEvent) => {
    if (e.target === root) ime.focus();
  });

  const handle: ViewportHandle = {
    root,
    frame,
    page,
    focus: () => ime.focus(),
    chord(key) {
      for (const action of ["down", "up"] as const)
        send({
          type: "input",
          event: { type: "key", action, key, code: `Key${key.toUpperCase()}`, modifiers: { alt: false, ctrl: true, meta: false, shift: false } },
        });
    },
    async paste() {
      try {
        sendText(await navigator.clipboard.readText());
      } catch {
        ctx.error(S.pasteFailed);
      }
    },
    toLocal(x, y) {
      const r = canvas.getBoundingClientRect();
      const size = pageSize();
      return { x: r.left + (x * r.width) / size.w, y: r.top + (y * r.height) / size.h };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stream.send({ type: "visible", visible: false });
      for (const off of offs.splice(0)) off();
      root.remove();
    },
  };
  return handle;
}
