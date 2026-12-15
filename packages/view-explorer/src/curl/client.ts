/** The `data.environments.list` and `data.http.*` routes the panel calls, as client `ui`. Tests pass a fake. */
import type { HttpRequestSpec } from "../../../lex/src/http/draft";
import type { DiffableResponse } from "../../../lex/src/http/response-diff";
import { rpc, RpcError, TOKEN_KEY, toError } from "../../../ui/src/core/rpc";
import { uiCoreStrings as coreStrings } from "@kedalion/strings";

export interface CurlEnvVar {
  name: string;
  /** Empty for a secret. */
  value?: string;
  secret?: boolean;
  enabled?: boolean;
  /** A secret with a stored value. */
  set?: boolean;
}
export interface CurlEnvironment {
  id: string;
  name: string;
  vars: CurlEnvVar[];
}

export interface CurlResponse extends DiffableResponse {
  id: string;
  statusText: string;
  url: string;
  redirected: boolean;
  ms: number;
  fileName: string;
  binary?: boolean;
}

export interface CurlClient {
  environments(): Promise<CurlEnvironment[]>;
  /** Rejects when `signal` aborts. */
  send(input: { request: HttpRequestSpec; environment?: string }, signal: AbortSignal): Promise<CurlResponse>;
  save(id: string, target: string): Promise<unknown>;
}

const post = async <T>(name: string, input: object): Promise<T> => (await rpc(name, input as never)) as T;

export const curlClient: CurlClient = {
  environments: async () => (await post<{ environments: CurlEnvironment[] }>("data.environments.list", {})).environments,
  // `rpc` takes no signal, and Cancel has to abort the request.
  async send(input, signal) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (token) headers["x-kedalion-token"] = token;
    let res: Response;
    try {
      res = await fetch("/api/data.http.send", { method: "POST", headers, body: JSON.stringify(input), signal });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new RpcError(0, "internal", "network", coreStrings.networkError);
    }
    if (!res.ok) throw await toError(res);
    return (await res.json()) as CurlResponse;
  },
  save: (id, target) => post("data.http.save", { id, target }),
};
