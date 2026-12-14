import { confirmPayload } from "@kedalion/contract";
import { expect, test } from "bun:test";
import { createConfirm, type ConfirmMessage } from "../src/confirm";

function setup(noWindowMs = 10_000) {
  const sent: [string, ConfirmMessage][] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let reveals = 0;
  const confirm = createConfirm({
    deliver: (page, m) => void sent.push([page, m]),
    reveal: () => void reveals++,
    noWindowMs,
    setTimer: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return () => void (t.live = false);
    },
  });
  const questions = () => sent.filter(([, m]) => !("withdraw" in m)) as [string, ConfirmMessage & { title: string }][];
  return { confirm, sent, timers, reveals: () => reveals, questions };
}

test("questions show one at a time in arrival order", async () => {
  const { confirm, questions } = setup();
  confirm.connectPage("a");
  const r1 = confirm.ask({ title: "1", message: "m" });
  const r2 = confirm.ask({ title: "2", message: "m" });
  expect(questions().map(([, m]) => m.title)).toEqual(["1"]);
  const id1 = questions()[0]![1].id;
  expect(confirm.answer("a", { id: id1, ok: true })).toBe(true);
  expect(await r1).toEqual({ ok: true });
  expect(questions().map(([, m]) => m.title)).toEqual(["1", "2"]);
  confirm.answer("a", { id: questions()[1]![1].id, ok: false });
  expect(await r2).toEqual({ ok: false });
});

test("target: named page, else newest non-popout, else newest", () => {
  const { confirm, questions } = setup();
  confirm.connectPage("main");
  confirm.connectPage("pop", { popout: true });
  void confirm.ask({ title: "x", message: "m" });
  expect(questions()[0]![0]).toBe("main");
  void confirm.ask({ title: "y", message: "m" }, { page: "pop" });
  confirm.answer("main", { id: questions()[0]![1].id, ok: true });
  expect(questions()[1]![0]).toBe("pop");
});

test("an answer from another page is refused", () => {
  const { confirm, questions } = setup();
  confirm.connectPage("a");
  confirm.connectPage("b");
  void confirm.ask({ title: "x", message: "m" }, { page: "a" });
  expect(confirm.answer("b", { id: questions()[0]![1].id, ok: true })).toBe(false);
  expect(confirm.pending()).toBe(1);
});

test("no page: reveal, wait, then noWindow", async () => {
  const { confirm, timers, reveals } = setup();
  const r = confirm.ask({ title: "x", message: "m" });
  expect(reveals()).toBe(1);
  expect(timers[0]!.ms).toBe(10_000);
  timers[0]!.fn();
  expect(await r).toEqual({ ok: false, reason: "noWindow" });
  expect(confirm.pending()).toBe(0);
});

test("a page that connects while waiting gets the question", async () => {
  const { confirm, questions, timers } = setup();
  const r = confirm.ask({ title: "x", message: "m" });
  confirm.connectPage("late");
  expect(timers[0]!.live).toBe(false);
  confirm.answer("late", { id: questions()[0]![1].id, ok: true });
  expect(await r).toEqual({ ok: true });
});

test("a disconnect re-asks on another page", () => {
  const { confirm, questions } = setup();
  confirm.connectPage("a");
  confirm.connectPage("b");
  void confirm.ask({ title: "x", message: "m" }, { page: "a" });
  confirm.disconnectPage("a");
  expect(questions().map(([p]) => p)).toEqual(["a", "b"]);
});

test("a disconnect with no page left waits for the window", async () => {
  const { confirm, timers } = setup();
  confirm.connectPage("a");
  const r = confirm.ask({ title: "x", message: "m" });
  confirm.disconnectPage("a");
  timers.at(-1)!.fn();
  expect(await r).toEqual({ ok: false, reason: "noWindow" });
});

test("withdraw closes the question on the page", async () => {
  const { confirm, sent } = setup();
  confirm.connectPage("a");
  const ac = new AbortController();
  const r = confirm.ask({ title: "x", message: "m" }, { signal: ac.signal });
  ac.abort();
  expect(await r).toEqual({ ok: false });
  expect(sent.at(-1)![1]).toMatchObject({ withdraw: true });
});

test("the quit dialog jumps the queue and the shown question returns after it", async () => {
  const { confirm, questions } = setup();
  confirm.connectPage("a");
  const tool = confirm.ask({ title: "tool", message: "m" });
  const queued = confirm.ask({ title: "queued", message: "m" });
  const quit = confirm.ask({ title: "quit", message: "m" }, { quit: true });
  expect(questions().map(([, m]) => m.title)).toEqual(["tool", "quit"]);
  confirm.answer("a", { id: questions()[1]![1].id, ok: false });
  expect(await quit).toEqual({ ok: false });
  expect(questions().map(([, m]) => m.title)).toEqual(["tool", "quit", "tool"]);
  confirm.answer("a", { id: questions()[2]![1].id, ok: true });
  expect(await tool).toEqual({ ok: true });
  confirm.answer("a", { id: questions()[3]![1].id, ok: true });
  expect(await queued).toEqual({ ok: true });
});

test("withdrawAll keeps the quit dialog and ends tool questions", async () => {
  const { confirm } = setup();
  confirm.connectPage("a");
  const tool = confirm.ask({ title: "tool", message: "m" });
  const quit = confirm.ask({ title: "quit", message: "m" }, { quit: true });
  confirm.withdrawAll();
  expect(await tool).toEqual({ ok: false });
  expect(confirm.pending()).toBe(1);
  void quit;
});

test("alt choice and passphrase value come through", async () => {
  const { confirm, questions } = setup();
  confirm.connectPage("a");
  const r = confirm.ask({ title: "x", message: "m", input: "passphrase", alt: { label: "Other" } });
  confirm.answer("a", { id: questions()[0]![1].id, ok: true, value: "pw", choice: "alt" });
  expect(await r).toEqual({ ok: true, choice: "alt", value: "pw" });
});

test("the topic schema accepts every field of a question and the withdrawal", () => {
  const { confirm, sent } = setup();
  confirm.connectPage("a");
  const c = new AbortController();
  void confirm.ask(
    {
      title: "t",
      message: "m",
      ok: "Go",
      okKey: "Enter",
      danger: true,
      input: "passphrase",
      cancel: "Keep",
      alt: { label: "Drop", danger: true },
      required: true,
    },
    { signal: c.signal },
  );
  c.abort();
  expect(sent.length).toBe(2);
  for (const [, m] of sent) expect(confirmPayload.parse(m)).toEqual(m);
  expect(confirmPayload.safeParse({ id: "1", title: "t", message: "m", quit: true }).success).toBe(true);
  expect(confirmPayload.safeParse({ id: "1", title: "t", message: "m", input: { value: "x" } }).success).toBe(false);
});
