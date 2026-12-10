import { AppError } from "@kedalion/contract";
import { run, type RunResult } from "@kedalion/proc";

export type RunFn = (cmd: string, args: readonly string[], opts: { timeout?: number; signal?: AbortSignal }) => Promise<RunResult>;

let runFn: RunFn = run;

/** Tests replace the process runner; returns the previous one. */
export function setKubectlRunner(fn: RunFn | undefined): RunFn {
  const prev = runFn;
  runFn = fn ?? run;
  return prev;
}

export interface KubectlOptions {
  context?: string;
  namespace?: string;
  signal?: AbortSignal;
  /** Milliseconds; default 20,000. */
  timeout?: number;
}

export const KUBECTL_TIMEOUT_MS = 20_000;
const UNKNOWN_CONTEXT = /context ["']?([^"'\s]+)["']? does not exist|cluster ["']?([^"'\s]+)["']? not found/i;

/** `kubectl [--context c] [-n ns] <args>` through `proc.run` (no shell); stdout on exit 0, else an `AppError`. */
export async function kubectl(args: readonly string[], opts: KubectlOptions = {}): Promise<string> {
  const argv = [...(opts.context ? ["--context", opts.context] : []), ...(opts.namespace ? ["-n", opts.namespace] : []), ...args];
  const timeout = opts.timeout ?? KUBECTL_TIMEOUT_MS;
  let r: RunResult;
  try {
    r = await runFn("kubectl", argv, { timeout, signal: opts.signal });
  } catch {
    throw new AppError("internal", "kubectl_missing", "kubectl is not installed or not on PATH.");
  }
  if (r.aborted) throw new AppError("internal", "aborted", "The call was cancelled.");
  if (r.timedOut) throw new AppError("internal", "timeout", `kubectl did not answer within ${Math.round(timeout / 1000)} s.`);
  if (r.code !== 0) {
    const stderr = r.stderr.trim();
    if (opts.context && UNKNOWN_CONTEXT.test(stderr)) {
      const saved = await kubectl(["config", "get-contexts", "-o", "name"], { timeout: 10_000 }).then((t) => t.split("\n").map((s) => s.trim()).filter(Boolean), () => []);
      throw new AppError("notfound", "unknown_context", `Unknown context "${opts.context}".${saved.length ? ` Saved: ${saved.join(", ")}` : ""}`);
    }
    throw new AppError("internal", "kubectl_failed", stderr || `kubectl exited with ${r.code}`);
  }
  return r.stdout;
}

/** `kubectl <args> -o json` parsed; shared with the Dashboard pods source. */
export async function kubectlJson(args: readonly string[], opts: KubectlOptions = {}): Promise<unknown> {
  const out = await kubectl([...args, "-o", "json"], opts);
  try {
    return JSON.parse(out);
  } catch {
    throw new AppError("internal", "kubectl_failed", "kubectl returned invalid JSON.");
  }
}

const apiResources = new Map<string, { at: number; names: string[] }>();
export const API_RESOURCES_TTL_MS = 60_000;

/** Kind names for suggestions: `kubectl api-resources -o name`, cached 60 s per context. */
export async function apiResourceNames(context: string, signal?: AbortSignal): Promise<string[]> {
  const hit = apiResources.get(context);
  if (hit && Date.now() - hit.at < API_RESOURCES_TTL_MS) return hit.names;
  const out = await kubectl(["api-resources", "-o", "name"], { context, signal });
  const names = out.split("\n").map((s) => s.trim()).filter(Boolean);
  apiResources.set(context, { at: Date.now(), names });
  return names;
}

export const clearApiResourceCache = (): void => apiResources.clear();

/** Names from `kubectl get <kind> -o name` (the `kind/` prefix removed); used after a failure only. */
export async function listNames(kind: string, opts: KubectlOptions): Promise<string[]> {
  const out = await kubectl(["get", kind, "-o", "name"], opts);
  return out.split("\n").map((s) => s.trim().replace(/^[^/]*\//, "")).filter(Boolean);
}
