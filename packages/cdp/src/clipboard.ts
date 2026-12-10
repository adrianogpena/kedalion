import type { CdpClient } from "./client";
import { mapInput } from "./input";

const MARK = "kedalion-clipboard-read";
const PASTE_BOX = `document.body.innerHTML = '<textarea></textarea>'`;

export interface ClipboardReader {
  /** Text copied in the browser since the previous call; undefined when nothing new was copied. */
  take(): Promise<string | undefined>;
}

/**
 * The headless browser has its own clipboard, apart from the system one. It is read through a hidden helper page in
 * its own browser context (created on the first `take`, not in the tab list), so the user's pages get no script and no
 * permission. After each read the helper copies a marker, which tells a new copy of the same text apart from an old
 * one. `onContext` runs before the page exists, so the tab list can leave it out. The trigger (150 ms after a click or
 * copy key) belongs to the caller.
 */
export function createClipboardReader(client: CdpClient, onContext: (browserContextId: string) => void): ClipboardReader {
  let session: Promise<string> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  async function open(): Promise<string> {
    const { browserContextId } = await client.send("Target.createBrowserContext");
    onContext(browserContextId);
    const { targetId } = await client.send("Target.createTarget", { url: "about:blank", browserContextId, background: true });
    const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });
    await client.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
    await client.send("Runtime.evaluate", { expression: PASTE_BOX }, sessionId);
    return sessionId;
  }

  async function read(): Promise<string | undefined> {
    session ??= open().catch((e) => {
      session = undefined;
      throw e;
    });
    const id = await session;
    const evaluate = async (expression: string) => (await client.send("Runtime.evaluate", { expression, returnByValue: true }, id)).result?.value;
    const chord = async (key: "c" | "v") => {
      for (const action of ["down", "up"] as const)
        for (const c of mapInput({ type: "key", action, key, code: `Key${key.toUpperCase()}`, modifiers: { ctrl: true, meta: process.platform === "darwin" } }))
          await client.send(c.method, c.params, id);
    };
    await evaluate(`{ const t = document.querySelector('textarea'); t.value = ''; t.focus(); }`);
    await chord("v");
    const text = await evaluate(`document.querySelector('textarea').value`);
    if (typeof text !== "string" || !text || text === MARK) return undefined;
    await evaluate(`{ const t = document.querySelector('textarea'); t.value = '${MARK}'; t.select(); }`);
    await chord("c");
    return text;
  }

  return {
    take() {
      const next = queue.then(read);
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
