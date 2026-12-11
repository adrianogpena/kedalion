// g8: the real reconcile and refetch the 60 s tick calls on resume (tests pass fakes).
import { resume } from "@kedalion/collectors/routes";
import { filesHolder } from "@kedalion/files/files-service";

/** `files` reconcile now; nothing when the service is not up. */
export async function filesReconcile(): Promise<void> {
  if (filesHolder.ready) await filesHolder.get().watch.reconcileNow();
}

/** Every subscribed collector source drops its backoff and refetches once. */
export const collectorsResume = (): Promise<void> => resume();
