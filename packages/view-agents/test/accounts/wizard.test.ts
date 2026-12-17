import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { offerStatusline } from "../../src/accounts/wizard";

useDom();

const ACCOUNTS = [{ id: ".claude" }, { id: ".claude-work" }];

function setup(show: boolean, answer: { ok: boolean; choice?: "alt" }) {
  const calls: string[] = [];
  const notices: string[] = [];
  const call = (async (name: string, input: any) => {
    calls.push(input?.account ? `${name}:${input.account}` : name);
    if (name === "statusline.prompt") return { show };
    if (name === "accounts.list") return { accounts: ACCOUNTS, active: ".claude" };
    return { ok: true };
  }) as any;
  const asked: string[] = [];
  const ask = { confirm: async (q: { message: string }) => (asked.push(q.message), answer) };
  const notify = { notice: (t: string) => notices.push(t), errorBar: () => {} };
  return { calls, notices, asked, run: () => offerStatusline({ call, ask, notify }) };
}

describe("offerStatusline", () => {
  test("does not ask when already answered", async () => {
    const s = setup(false, { ok: true });
    await s.run();
    expect(s.calls).toEqual(["statusline.prompt"]);
  });
  test("Yes installs for every account", async () => {
    const s = setup(true, { ok: true });
    await s.run();
    expect(s.calls).toEqual(["statusline.prompt", "accounts.list", "statusline.install:.claude", "statusline.install:.claude-work"]);
    expect(s.notices.length).toBe(1);
    for (const said of ["settings.json", "every Claude account", "email", "Remove it"]) expect(s.asked[0]).toContain(said);
  });
  test("No only records the answer", async () => {
    const s = setup(true, { ok: true, choice: "alt" });
    await s.run();
    expect(s.calls).toEqual(["statusline.prompt", "statusline.decline"]);
  });
  test("closing records nothing", async () => {
    const s = setup(true, { ok: false });
    await s.run();
    expect(s.calls).toEqual(["statusline.prompt"]);
  });
});
