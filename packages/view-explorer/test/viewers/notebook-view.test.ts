import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext } from "../../src/viewers/frame";

useDom();

let notebookViewer: typeof import("../../src/viewers/notebook-view").notebookViewer;
beforeAll(async () => {
  ({ notebookViewer } = await import("../../src/viewers/notebook-view"));
});

afterEach(() => document.body.replaceChildren());

const FIXTURE = JSON.stringify({
  metadata: { language_info: { name: "python" } },
  cells: [
    { cell_type: "markdown", source: ["# Title\n", "<script>x()</script>"] },
    {
      cell_type: "code",
      execution_count: 3,
      source: "print(1)",
      outputs: [
        { output_type: "stream", text: ["1\n"] },
        { output_type: "error", ename: "E", evalue: "bad", traceback: ["\u001b[31mTrace\u001b[0m"] },
        { output_type: "display_data", data: { "image/png": "iVBO\nRw0=" } },
      ],
    },
  ],
});

async function setup(text = FIXTURE) {
  const host = document.createElement("div");
  document.body.append(host);
  const state = { buffers: { of: () => undefined } };
  await notebookViewer({ host, text, tabId: "t", state } as unknown as ViewerContext);
  return host;
}

describe("notebook viewer", () => {
  test("draws markdown and code cells with their outputs", async () => {
    const host = await setup();
    const cells = host.querySelectorAll(".nc-fv-cell");
    expect(cells).toHaveLength(2);
    expect(cells[0]!.querySelector("h1")!.textContent).toBe("Title");
    expect(host.querySelector("script")).toBeNull();
    expect(cells[1]!.querySelector("b")!.textContent).toBe("[3]");
    expect(cells[1]!.querySelector("pre[data-err]")!.textContent).toBe("Trace");
    expect(cells[1]!.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,iVBORw0=");
  });

  test("a notebook without cells or with bad JSON shows a banner", async () => {
    expect((await setup("{}")).textContent).toContain("no cells");
    document.body.replaceChildren();
    expect((await setup("{")).textContent).toContain("Not a notebook");
  });
});
