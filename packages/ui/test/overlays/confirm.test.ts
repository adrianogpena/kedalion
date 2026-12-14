import { afterEach, beforeEach, expect, test } from "bun:test";
import { createConfirm, type ConfirmHost } from "../../src/overlays/confirm";
import { useDom } from "../dom";

useDom();

let root: HTMLElement;
let host: ConfirmHost;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  host = createConfirm(root);
});
afterEach(() => {
  host.destroy();
  root.remove();
});

const dlg = () => root.querySelector("dialog") as HTMLDialogElement | null;
const btn = (act: string) => root.querySelector(`[data-act="${act}"]`) as HTMLButtonElement;
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

test("OK accepts and Cancel declines, with custom labels", async () => {
  const p = host.ask({ title: "T", message: "M", ok: "Yes" });
  expect(btn("ok").textContent).toBe("Yes");
  expect(btn("cancel").textContent).toBe("Cancel");
  btn("ok").click();
  expect(await p).toEqual({ ok: true });
  const p2 = host.ask({ title: "T", message: "M" });
  btn("cancel").click();
  expect(await p2).toEqual({ ok: false });
});

test("Esc and the backdrop decline", async () => {
  const p = host.ask({ title: "T", message: "M" });
  fire(dlg()!, "cancel");
  expect(await p).toEqual({ ok: false });
  const p2 = host.ask({ title: "T", message: "M" });
  fire(dlg()!, "click");
  expect(await p2).toEqual({ ok: false });
});

test("required ignores Esc and the backdrop", async () => {
  let done = false;
  const p = host.ask({ title: "T", message: "M", required: true }).then((r) => {
    done = true;
    return r;
  });
  fire(dlg()!, "cancel");
  fire(dlg()!, "click");
  await Promise.resolve();
  expect(done).toBe(false);
  expect(dlg()).not.toBeNull();
  btn("ok").click();
  expect(await p).toEqual({ ok: true });
});

test("danger focuses Cancel and styles OK as danger", () => {
  void host.ask({ title: "T", message: "M", danger: true });
  expect(document.activeElement).toBe(btn("cancel"));
  expect(btn("ok").dataset.variant).toBe("danger");
});

test("alt is a second accept button", async () => {
  const p = host.ask({ title: "T", message: "M", alt: "Other" });
  expect(btn("alt").textContent).toBe("Other");
  btn("alt").click();
  expect(await p).toEqual({ ok: true, choice: "alt" });
});

test("passphrase input disables OK while empty and returns the value", async () => {
  const p = host.ask({ title: "T", message: "M", input: "passphrase" });
  const input = root.querySelector("input") as HTMLInputElement;
  expect(input.type).toBe("password");
  expect(btn("ok").disabled).toBe(true);
  input.value = "secret";
  fire(input, "input");
  expect(btn("ok").disabled).toBe(false);
  btn("ok").click();
  expect(await p).toEqual({ ok: true, value: "secret" });
});

test("questions show one at a time in arrival order", async () => {
  const a = host.ask({ title: "A", message: "m" });
  const b = host.ask({ title: "B", message: "m" });
  expect(root.querySelectorAll("dialog").length).toBe(1);
  expect(root.querySelector("h2")!.textContent).toBe("A");
  btn("ok").click();
  await a;
  expect(root.querySelector("h2")!.textContent).toBe("B");
  btn("cancel").click();
  expect(await b).toEqual({ ok: false });
});

test("the quit dialog jumps the queue", () => {
  void host.ask({ title: "A", message: "m" });
  void host.ask({ title: "B", message: "m" });
  host.show("q", { title: "Quit", message: "m", quit: true }, () => {});
  btn("cancel").click();
  expect(root.querySelector("h2")!.textContent).toBe("Quit");
});

test("a withdrawn server question closes without an answer", () => {
  const answers: unknown[] = [];
  host.show("s1", { title: "S", message: "m" }, (r) => answers.push(r));
  expect(dlg()).not.toBeNull();
  host.withdraw("s1");
  expect(dlg()).toBeNull();
  expect(answers).toEqual([]);
});

test("a server question answers through its callback", () => {
  const answers: unknown[] = [];
  host.show("s2", { title: "S", message: "m", alt: { label: "Alt" } }, (r) => answers.push(r));
  btn("alt").click();
  expect(answers).toEqual([{ ok: true, choice: "alt" }]);
});

const field = () => root.querySelector(".nc-input") as HTMLInputElement;
const type = (value: string) => {
  field().value = value;
  fire(field(), "input");
};
const key = (ctrlKey: boolean) => {
  const e = new KeyboardEvent("keydown", { key: "Enter", ctrlKey, bubbles: true, cancelable: true });
  field().dispatchEvent(e);
  return e;
};

test("cancel renames the second button and alt can be a danger button", async () => {
  const p = host.ask({ title: "T", message: "M", cancel: "Keep", alt: { label: "Drop", danger: true } });
  expect(btn("cancel").textContent).toBe("Keep");
  expect(btn("alt").textContent).toBe("Drop");
  expect(btn("alt").dataset.variant).toBe("danger");
  btn("alt").click();
  expect(await p).toEqual({ ok: true, choice: "alt" });
});

test("a text input is prefilled, labelled, selected and returns the edited text", async () => {
  const p = host.ask({ title: "T", message: "M", input: { value: "old.txt", label: "Name" } });
  expect(field().type).toBe("text");
  expect(field().value).toBe("old.txt");
  expect(root.querySelector("label")!.textContent).toBe("Name");
  expect(root.querySelector("label")!.getAttribute("for")).toBe(field().id);
  expect(document.activeElement).toBe(field());
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, 7]);
  type("");
  expect(btn("ok").disabled).toBe(true);
  type("new.txt");
  btn("ok").click();
  expect(await p).toEqual({ ok: true, value: "new.txt" });
});

test("required: false accepts an empty text", async () => {
  const p = host.ask({ title: "T", message: "M", input: { required: false } });
  expect(btn("ok").disabled).toBe(false);
  btn("ok").click();
  expect(await p).toEqual({ ok: true, value: "" });
});

test("multiline keeps Enter for new lines and accepts on Ctrl+Enter", async () => {
  const p = host.ask({ title: "T", message: "M", input: { multiline: true } });
  expect(field().tagName).toBe("TEXTAREA");
  key(true);
  expect(dlg()).not.toBeNull();
  type("a\nb");
  expect(key(false).defaultPrevented).toBe(false);
  expect(dlg()).not.toBeNull();
  key(true);
  expect(await p).toEqual({ ok: true, value: "a\nb" });
});

test("abort withdraws a shown question and the next one shows", async () => {
  const c = new AbortController();
  const a = host.ask({ title: "A", message: "m", signal: c.signal });
  const b = host.ask({ title: "B", message: "m" });
  c.abort();
  expect(await a).toEqual({ ok: false });
  expect(root.querySelector("h2")!.textContent).toBe("B");
  btn("ok").click();
  expect(await b).toEqual({ ok: true });
});

test("abort withdraws a queued question, and an aborted signal never shows one", async () => {
  const c = new AbortController();
  const a = host.ask({ title: "A", message: "m" });
  const b = host.ask({ title: "B", message: "m", signal: c.signal });
  const d = host.ask({ title: "D", message: "m" });
  c.abort();
  expect(await b).toEqual({ ok: false });
  expect(root.querySelector("h2")!.textContent).toBe("A");
  btn("ok").click();
  await a;
  expect(root.querySelector("h2")!.textContent).toBe("D");
  btn("ok").click();
  await d;
  expect(await host.ask({ title: "E", message: "m", signal: c.signal })).toEqual({ ok: false });
  expect(dlg()).toBeNull();
});
