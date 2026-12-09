import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApprovals, approvalKey, hashKey, type ApprovalsJson } from "../src/approvals";
import type { ConfirmQuestion, ConfirmResult } from "../src/confirm";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const json: ApprovalsJson = {
  read(file, accept) {
    if (!existsSync(file)) return undefined;
    const v = JSON.parse(readFileSync(file, "utf8"));
    return accept && !accept(v) ? undefined : v;
  },
  write(file, value) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  },
};

function setup(answers: Partial<ConfirmResult>[]) {
  const dir = mkdtempSync(join(tmpdir(), "kd-appr-"));
  dirs.push(dir);
  const file = join(dir, "agents", "approved-hooks.json");
  const asked: { q: ConfirmQuestion; page?: string }[] = [];
  const approvals = createApprovals({
    file,
    json,
    confirm: async (q, o) => {
      asked.push({ q, ...(o.page === undefined ? {} : { page: o.page }) });
      return { ok: true, ...(answers.shift() ?? {}) } as ConfirmResult;
    },
  });
  return { file, approvals, asked };
}

test("hash prefixes keep kinds apart", () => {
  expect(approvalKey.hook("  run  ")).toBe("run");
  expect(hashKey(approvalKey.claudeCommand("x"))).not.toBe(hashKey(approvalKey.hook("x")));
  expect(approvalKey.shellPath("bash", "/bin/bash")).toBe("shellPath:bash:/bin/bash");
  expect(approvalKey.browserExecutable("/b")).toBe("browserExecutable:/b");
  expect(approvalKey.externalBrowser("/b")).toBe("externalBrowser:/b");
  expect(approvalKey.claudeArgs(["a", "b"])).toBe('claudeArgs:["a","b"]');
  expect(approvalKey.profile("p", { env: { B: "1", A: "2" } })).toBe(
    'profile:{"shell":"p","command":"","args":[],"env":{"A":"2","B":"1"}}',
  );
});

test("nothing is approved before load; an approved key is not asked again", async () => {
  const { approvals, asked, file } = setup([]);
  const patch = { agents: { claudeCommand: " claude " } };
  await approvals.check(patch, {}, { page: "p1" });
  expect(asked).toHaveLength(1);
  expect(asked[0]!.page).toBe("p1");
  expect(asked[0]!.q).toEqual({
    title: "Kedalion: allow Claude command?",
    message: "Allow Kedalion to start Claude sessions with this program?\n\nclaude",
    ok: "Allow",
  });
  expect(JSON.parse(readFileSync(file, "utf8")).sha256).toEqual([hashKey("claudeCommand:claude")]);
  approvals.load();
  await approvals.check(patch, {});
  expect(asked).toHaveLength(1);
});

test("a decline rejects the save and stores nothing", async () => {
  const { approvals, file } = setup([{ ok: false }]);
  const patch = { general: { browser: "C:\\x\\b.exe" }, agents: { hooks: { finished: "notify.cmd" } } };
  const e = await approvals.check(patch, {}).catch((x) => x);
  expect(e.code).toBe("hookNotApproved");
  expect(e.message).toBe("The hook command was not approved; settings not saved.");
  expect(existsSync(file)).toBe(false);
});

test("no window rejects with its message", async () => {
  const { approvals } = setup([{ ok: false, reason: "noWindow" }]);
  const e = await approvals.check({ browser: { executable: "/b" } }, {}).catch((x) => x);
  expect(e.message).toBe("No window to confirm; open Kedalion and retry.");
});

test("only settings in the patch are asked; unapproved lists the rest", async () => {
  const { approvals, asked } = setup([]);
  const current = { terminal: { shellPaths: { bash: "/bin/bash" } } };
  await approvals.check({ keyboard: { chordTimeout: 1000 } }, current);
  expect(asked).toHaveLength(0);
  approvals.load();
  expect(approvals.unapproved(current)).toEqual([{ key: "shellPath:bash:/bin/bash", entry: "bash" }]);
});

test("a hash added meanwhile stays", async () => {
  const { approvals, file } = setup([]);
  approvals.load();
  json.write(file, { sha256: ["abc"] });
  await approvals.check({ browser: { executable: "/b" } }, {});
  expect(JSON.parse(readFileSync(file, "utf8")).sha256).toEqual(["abc", hashKey("browserExecutable:/b")]);
});
