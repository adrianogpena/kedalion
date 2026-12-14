import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext } from "../../src/viewers/frame";

useDom();

let env: typeof import("../../src/viewers/env-view");
beforeAll(async () => {
  env = await import("../../src/viewers/env-view");
});

afterEach(() => document.body.replaceChildren());

async function setup(text: string) {
  const host = document.createElement("div");
  document.body.append(host);
  await env.envViewer({ host, text } as unknown as ViewerContext);
  const click = (selector: string) => host.querySelector<HTMLElement>(selector)!.click();
  return { host, click };
}

describe("env viewer", () => {
  test("keeps values out of the document until revealed", async () => {
    const { host, click } = await setup('# note\nTOKEN="s3cret"\nexport OTHER=two\n');
    expect(host.innerHTML).not.toContain("s3cret");
    click("button[data-line='1']");
    expect(host.innerHTML).toContain("s3cret");
    expect(host.innerHTML).not.toContain(">two<");
    click("button[data-act=all]");
    expect(host.innerHTML).toContain(">two<");
    click("button[data-act=all]");
    expect(host.innerHTML).not.toContain("s3cret");
  });
});
