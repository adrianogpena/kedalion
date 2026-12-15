import { ask, notify } from "../../../../ui/src/core/services";
import { dashboardOpsStrings as S } from "@kedalion/strings";
import { errText } from "./dom";

export interface PodRef {
  context: string;
  namespace: string;
  name: string;
}

/** Asks first, then calls `restart` (a confirmed `kubectl delete pod`). Resolves to true when the pod was deleted. */
export async function restartPod(act: (action: string, payload?: unknown) => Promise<unknown>, pod: PodRef): Promise<boolean> {
  const answer = await ask.confirm({
    title: S.podsRestartTitle,
    message: S.podsRestartMessage(pod.name, `${pod.context}/${pod.namespace}`),
    ok: S.podsRestartOk,
    danger: true,
  });
  if (!answer.ok) return false;
  try {
    const res = (await act("restart", { context: pod.context, namespace: pod.namespace, pod: pod.name })) as { ok?: boolean } | null;
    if (res && res.ok === false) return false;
    notify.notice(S.podsRestarted(pod.name));
    return true;
  } catch (e) {
    notify.toast({ level: "error", text: errText(e, S.podsFailed) });
    return false;
  }
}
