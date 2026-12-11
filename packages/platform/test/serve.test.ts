import { expect, test } from "bun:test";
import { serve } from "../src/serve";

test("serve accepts idleTimeout 0 and answers", async () => {
  const server = serve({ port: 0, fetch: () => new Response("ok"), idleTimeout: 0 });
  try {
    expect(await (await fetch(`http://127.0.0.1:${server.port}/`)).text()).toBe("ok");
  } finally {
    server.stop(true);
  }
});
