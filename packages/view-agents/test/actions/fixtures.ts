import type { AgentSessionView, AgentsTree, AgentsTreePatch, AgentsTreePatchReply } from "@kedalion/contract/agents";
import { provide } from "../../../ui/src/core/services";
import { signal } from "../../../ui/src/core/signal";
import type { AgentsCtx, PaneTarget } from "../../src/ctx";

export type Call = { name: string; input: unknown };

export function session(over: Partial<AgentSessionView> & { id: string }): AgentSessionView {
  return {
    account: "default",
    project: "p1",
    cwd: "C:/p1",
    gitBranch: null,
    name: null,
    title: "A title",
    firstPrompt: "hello",
    displayName: "A title",
    updatedAt: 1,
    pinned: null,
    archived: false,
    status: "idle",
    statusSince: 1,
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

export interface Harness {
  ctx: AgentsCtx;
  calls: Call[];
  patches: AgentsTreePatch[];
  opened: PaneTarget[];
  notices: string[];
  toasts: string[];
  errors: Array<string | undefined>;
  confirms: Array<{ title: string; message: string }>;
  answer: { ok: boolean };
}

export function harness(
  sessions: AgentSessionView[],
  replies: Record<string, (input: unknown) => unknown> = {},
  tree: AgentsTree | null = null,
): Harness {
  const calls: Call[] = [];
  const patches: AgentsTreePatch[] = [];
  const opened: PaneTarget[] = [];
  const notices: string[] = [];
  const toasts: string[] = [];
  const errors: Array<string | undefined> = [];
  const confirms: Array<{ title: string; message: string }> = [];
  const answer = { ok: true };
  provide("notify", {
    toast: (o) => void toasts.push(o.text),
    notice: (t) => void notices.push(t),
    errorBar: (_k, t) => void errors.push(t),
  });
  provide("ask", {
    confirm: async (o) => {
      confirms.push({ title: o.title, message: o.message });
      return { ok: answer.ok };
    },
    file: async () => undefined,
  });
  const focus = signal<PaneTarget | null>(null);
  const ctx = {
    store: {
      sessions: signal(sessions),
      tree: signal(tree),
      patchTree: async (p: AgentsTreePatch): Promise<AgentsTreePatchReply> => {
        patches.push(p);
        return { ok: true, tree: tree as AgentsTree };
      },
    },
    call: async (name: string, input: unknown) => {
      calls.push({ name, input });
      const f = replies[name];
      if (!f) throw new Error(`no fake for ${name}`);
      return f(input);
    },
    search: async () => {},
    selection: signal<string[]>([]),
    focus,
    ui: signal({}),
    open: (t: PaneTarget) => {
      opened.push(t);
      focus.set(t);
    },
  } as unknown as AgentsCtx;
  return { ctx, calls, patches, opened, notices, toasts, errors, confirms, answer };
}
