import type { AgentSessionView } from "@kedalion/contract/agents";

export function sess(id: string, over: Partial<AgentSessionView> = {}): AgentSessionView {
  return {
    id,
    account: "a1",
    project: "p1",
    cwd: null,
    gitBranch: null,
    name: null,
    title: `title ${id}`,
    firstPrompt: null,
    displayName: `title ${id}`,
    updatedAt: 1000,
    pinned: null,
    archived: false,
    status: "idle",
    statusSince: 1000,
    live: false,
    external: false,
    shellOnly: false,
    errorMessage: null,
    contextPercent: null,
    startupContextPercent: null,
    model: null,
    effort: null,
    version: null,
    launchId: null,
    ...over,
  };
}
