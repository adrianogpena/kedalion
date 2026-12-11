import { expect, test } from "bun:test";
import type * as C from "@kedalion/contract/agents";
import type { AgentAccount, AgentSessionView, AgentsTree, AgentStatus } from "../../src/types";
import type { AccountPrefsMap } from "../../src/accounts/prefs";
import type { BudgetView } from "../../src/usage/budgets";
import type { UsageObject } from "../../src/usage/usage-object";
import type { GitBadge } from "../../src/runtime/git-poll";
import type { SkillRow } from "../../src/tree/skills";
import type { TrashEntry } from "../../src/tree/trash";
import type { PrepareResult } from "../../src/launch/prepare";
import type { AgentsProjects } from "../../src/tree/projects";

type Assignable<S, T> = [S] extends [T] ? true : false;
const yes = <T extends true>(): T | undefined => undefined;

test("server types are assignable to the contract types", () => {
  yes<Assignable<AgentSessionView, C.AgentSessionView>>();
  yes<Assignable<AgentsTree, C.AgentsTree>>();
  yes<Assignable<AgentAccount, C.AgentAccount>>();
  yes<Assignable<AgentStatus, C.AgentStatus>>();
  yes<Assignable<UsageObject, C.AgentsUsage>>();
  yes<Assignable<BudgetView, C.BudgetView>>();
  yes<Assignable<GitBadge, C.GitBadge>>();
  yes<Assignable<AccountPrefsMap, C.AccountPrefsMap>>();
  yes<Assignable<SkillRow, C.SkillEntry>>();
  yes<Assignable<TrashEntry, C.TrashEntry>>();
  yes<Assignable<PrepareResult, C.PrepareReply>>();
  yes<Assignable<ReturnType<AgentsProjects["list"]>[number], C.AgentsProject>>();
  expect(true).toBe(true);
});
