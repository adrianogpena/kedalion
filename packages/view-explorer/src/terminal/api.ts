/** The terminal routes an Explorer terminal tab calls. */
import { rpc, type RouteShape } from "../../../ui/src/core/rpc";

export type Opened = { session: string; ticket: string };
/** What is read of `SessionInfo`; `exited` is absent while the session lives. */
export type SessionState = { id: string; shell?: string; running?: boolean; exited?: number | null };

export interface TerminalApi {
  /** A new shell in a project folder, with the default profile. */
  open(input: { cols: number; rows: number; root: string; path: string }): Promise<Opened>;
  attach(session: string): Promise<Opened>;
  close(session: string): Promise<void>;
  sessions(): Promise<SessionState[]>;
  resolvePaths(session: string, paths: string[]): Promise<(string | null)[]>;
}

const post = async <T>(id: string, input: object): Promise<T> => (await rpc<RouteShape>(id, input)) as T;

export const terminalApi: TerminalApi = {
  open: (input) => post("terminal.open", input),
  attach: (session) => post("terminal.attach", { session, view: "interactive" }),
  close: async (session) => void (await post("terminal.close", { session })),
  sessions: () => post("terminal.sessions", {}),
  resolvePaths: (session, paths) => post("terminal.resolvePaths", { session, paths }),
};
