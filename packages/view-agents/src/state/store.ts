import type {
  AccountPrefsMap,
  AgentSessionView,
  AgentsTree,
  AgentsTreePatch,
  AgentsTreePatchReply,
  AgentsUsage,
  AgentStatus,
  GitBadge,
} from "@kedalion/contract/agents";
import { onTopic } from "../../../ui/src/core/socket";
import { signal, type Signal } from "../../../ui/src/core/signal";
import { call, type AgentsCall } from "../api";

export interface AgentsStore {
  sessions: Signal<AgentSessionView[]>;
  /** Last `agents.status` frame (id -> status); also merged into `sessions`. */
  status: Signal<Record<string, AgentStatus>>;
  usage: Signal<AgentsUsage | null>;
  git: Signal<Record<string, GitBadge | null>>;
  accountPrefs: Signal<AccountPrefsMap>;
  /** `null` until `agents.tree.get` answered. */
  tree: Signal<AgentsTree | null>;
  /**
   * Applies a tree patch: collapse, sort and view show at once, then every patch is sent (one at a time, in call order)
   * and the tree of the server reply replaces the local one. Resolves with the reply (`ok`, `error`: `noop`, `activeView`, `invalid`);
   * a failed request restores the tree from before the patch and rejects.
   */
  patchTree(patch: AgentsTreePatch): Promise<AgentsTreePatchReply>;
  /** Resolves when the tree has loaded (or failed to) and the first `agents.sessions` frame has arrived. */
  ready: Promise<void>;
  dispose(): void;
}

export interface AgentsStoreDeps {
  onTopic?: (name: string, fn: (data: unknown) => void) => () => void;
  call?: AgentsCall;
}

function optimistic(tree: AgentsTree, patch: AgentsTreePatch): AgentsTree | null {
  if (patch.op === "collapse") {
    const collapsed = { ...tree.collapsed };
    if (patch.collapsed) collapsed[patch.key] = true;
    else delete collapsed[patch.key];
    return { ...tree, collapsed };
  }
  if (patch.op === "sort") return { ...tree, sort: patch.value };
  if (patch.op === "view") return { ...tree, view: patch.value };
  return null;
}

export function createAgentsStore(deps: AgentsStoreDeps = {}): AgentsStore {
  const subscribe = deps.onTopic ?? onTopic;
  const rpc = deps.call ?? call;
  const sessions = signal<AgentSessionView[]>([]);
  const status = signal<Record<string, AgentStatus>>({});
  const usage = signal<AgentsUsage | null>(null);
  const git = signal<Record<string, GitBadge | null>>({});
  const accountPrefs = signal<AccountPrefsMap>({});
  const tree = signal<AgentsTree | null>(null);

  let disposed = false;
  let gotSessions: () => void = () => {};
  const firstSessions = new Promise<void>((resolve) => {
    gotSessions = resolve;
  });

  const offs = [
    subscribe("agents.sessions", (d) => {
      if (disposed || !Array.isArray(d)) return;
      sessions.set(d as AgentSessionView[]);
      gotSessions();
    }),
    subscribe("agents.status", (d) => {
      if (disposed || typeof d !== "object" || d === null) return;
      const map = d as Record<string, AgentStatus>;
      status.set(map);
      const rows = sessions.get();
      if (rows.some((r) => map[r.id] !== undefined && map[r.id] !== r.status)) {
        sessions.set(rows.map((r) => (map[r.id] !== undefined && map[r.id] !== r.status ? { ...r, status: map[r.id]! } : r)));
      }
    }),
    subscribe("agents.usage", (d) => {
      if (!disposed && typeof d === "object" && d !== null) usage.set(d as AgentsUsage);
    }),
    subscribe("agents.git", (d) => {
      if (!disposed && typeof d === "object" && d !== null) git.set(d as Record<string, GitBadge | null>);
    }),
    subscribe("agents.accountPrefs", (d) => {
      if (!disposed && typeof d === "object" && d !== null) accountPrefs.set(d as AccountPrefsMap);
    }),
  ];

  const loaded = rpc("tree.get", {}).then(
    (t) => {
      if (!disposed && tree.get() === null) tree.set(t);
    },
    () => {},
  );

  let queue: Promise<unknown> = Promise.resolve();

  function patchTree(patch: AgentsTreePatch): Promise<AgentsTreePatchReply> {
    const before = tree.get();
    const guess = before ? optimistic(before, patch) : null;
    if (guess) tree.set(guess);
    const run = async (): Promise<AgentsTreePatchReply> => {
      try {
        const reply = await rpc("tree.patch", patch);
        if (!disposed) tree.set(reply.tree);
        return reply;
      } catch (e) {
        if (!disposed && before && guess && tree.get() === guess) tree.set(before);
        throw e;
      }
    };
    const result = queue.then(run, run);
    queue = result.catch(() => {});
    return result;
  }

  return {
    sessions,
    status,
    usage,
    git,
    accountPrefs,
    tree,
    patchTree,
    ready: Promise.all([loaded, firstSessions]).then(() => {}),
    dispose() {
      disposed = true;
      for (const off of offs) off();
    },
  };
}
