import type { SelectOption } from "@kedalion/contract/browser";
import type { BrowserCtx, ViewportHandle } from "../ctx";
import type { MenuHost } from "./menu";

function asOption(o: unknown): SelectOption | undefined {
  if (typeof o !== "object" || o === null) return undefined;
  const r = o as Record<string, unknown>;
  if (typeof r.value !== "string") return undefined;
  return { value: r.value, label: typeof r.label === "string" ? r.label : "", selected: r.selected === true, disabled: r.disabled === true };
}

/** Native select: a menu of its options where the pointer was last released; the choice goes back as `selectChoice`. */
export function mountSelect(vp: ViewportHandle, ctx: BrowserCtx, menus: MenuHost): () => void {
  let pointer = { x: 0, y: 0 };
  const track = (e: Event): void => {
    const m = e as MouseEvent;
    pointer = { x: m.clientX, y: m.clientY };
  };
  vp.page.addEventListener("mouseup", track, true);
  vp.page.addEventListener("pointerup", track, true);

  const off = ctx.store.on("select", (msg) => {
    const tab = ctx.store.activeId.get();
    if (tab !== undefined && msg.tab !== tab) return;
    const options = msg.options.map(asOption).filter((o): o is SelectOption => o !== undefined);
    menus.open(
      options.map((o) => ({
        label: o.label || o.value,
        radio: true,
        checked: o.selected,
        disabled: o.disabled,
        run: () => {
          ctx.stream.send({ type: "selectChoice", id: msg.id, value: o.value });
          vp.focus();
        },
      })),
      pointer,
      vp.root,
    );
  });

  return () => {
    off();
    vp.page.removeEventListener("mouseup", track, true);
    vp.page.removeEventListener("pointerup", track, true);
  };
}
