// Bridge from the running agents runtime to the app bus: a new subscriber of an agents topic gets the last published payload first.
// compose.ts maps the topics' `initial` entries to `agentsInitial(key)`; the runtime fills the getters on start and clears them on stop.
export interface AgentsSnapshot {
  sessions(): unknown;
  status(): unknown;
  usage(): unknown;
  git(): unknown;
  accountPrefs(): unknown;
}

export type AgentsSnapshotKey = keyof AgentsSnapshot;

let current: AgentsSnapshot | undefined;

export function setAgentsSnapshot(snapshot: AgentsSnapshot | undefined): void {
  current = snapshot;
}

/** The last published payload of one agents topic, `undefined` before the first publish (no initial frame is sent then). */
export function agentsInitial(key: AgentsSnapshotKey): unknown {
  try {
    return current?.[key]();
  } catch {
    return undefined;
  }
}
