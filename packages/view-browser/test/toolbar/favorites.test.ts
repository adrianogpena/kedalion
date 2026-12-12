import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { loadElements } from "../elements";
import { fakeCtx, tick, type FakeCtx } from "../state/fakes";

useDom();

let mountFavorites: typeof import("../../src/favorites/index").mountFavorites;

beforeAll(async () => {
  await loadElements();
  ({ mountFavorites } = await import("../../src/favorites/index"));
});

let host: HTMLElement;
let f: FakeCtx;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  host.remove();
  document.body.querySelectorAll(".nc-menu").forEach((m) => m.remove());
});

async function setup(favorites: string[]): Promise<void> {
  f = fakeCtx({ replies: { "favorites.get": { favorites } } });
  await tick();
}

const rows = () => [...host.querySelectorAll<HTMLElement>(".nc-fav")].map((r) => r.dataset.url);
const menuItem = (id: string) => document.querySelector<HTMLButtonElement>(`.nc-menu [data-action="${id}"]`)!;
const menuAt = (url: string) =>
  host.querySelector(`[data-url="${url}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));

test("the empty list shows the spec text", async () => {
  await setup([]);
  mountFavorites(host, f.ctx);
  expect(host.querySelector(".nc-fav-empty")!.textContent).toBe("No favorites yet. Use the star in the address box to add this page.");
});

test("click opens in the current tab, middle-click in a new one", async () => {
  await setup(["https://a.test/", "https://b.test/"]);
  f.push({ type: "tabs", tabs: [{ id: "t1", targetId: "x", url: "https://z.test/", title: "", loading: false, canGoBack: false, canGoForward: false, owner: "user", openedBy: "user", openedAt: 0, lastUsedAt: 0, pinned: null }], active: "t1" });
  mountFavorites(host, f.ctx);
  const open = host.querySelector<HTMLElement>('[data-url="https://a.test/"] .nc-fav-open')!;
  open.click();
  await tick();
  expect(f.calls.at(-1)).toEqual({ name: "tabs.navigate", input: { id: "t1", url: "https://a.test/" } });
  const b = host.querySelector<HTMLElement>('[data-url="https://b.test/"] .nc-fav-open')!;
  b.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 1 }));
  b.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
  await tick();
  expect(f.calls.at(-1)).toEqual({ name: "tabs.open", input: { url: "https://b.test/", activate: true } });
});

test("the row menu moves, removes and copies", async () => {
  await setup(["https://a.test/", "https://b.test/", "https://c.test/"]);
  const copied: string[] = [];
  mountFavorites(host, f.ctx, { copy: async (t) => void copied.push(t) });
  expect(rows()).toEqual(["https://a.test/", "https://b.test/", "https://c.test/"]);
  menuAt("https://b.test/");
  expect(menuItem("up").disabled).toBe(false);
  menuItem("up").click();
  await tick();
  expect(f.ctx.store.favorites.get()).toEqual(["https://b.test/", "https://a.test/", "https://c.test/"]);
  expect(rows()[0]).toBe("https://b.test/");
  document.querySelectorAll(".nc-menu").forEach((m) => m.remove());
  menuAt("https://c.test/");
  expect(menuItem("down").disabled).toBe(true);
  menuItem("copy").click();
  await tick();
  expect(copied).toEqual(["https://c.test/"]);
  expect(f.notices).toEqual(["Copied"]);
  document.querySelectorAll(".nc-menu").forEach((m) => m.remove());
  menuAt("https://a.test/");
  menuItem("remove").click();
  await tick();
  expect(f.ctx.store.favorites.get()).toEqual(["https://b.test/", "https://c.test/"]);
  expect(rows()).toEqual(["https://b.test/", "https://c.test/"]);
});
