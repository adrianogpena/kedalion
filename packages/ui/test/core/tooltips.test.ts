import { expect, test } from "bun:test";
import { labelTooltips, mountLabelTooltips, unnamedIconControls } from "../../src/core/tooltips";
import { useDom } from "../dom";

useDom();

const make = (html: string): HTMLElement => {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
};

test("an icon-only button gets its aria-label as tooltip; text buttons and existing titles are kept", () => {
  const root = make(`<button id="a" aria-label="New file"></button><button id="b" aria-label="Add">Add</button><button id="c" title="Own" aria-label="Other"></button>`);
  labelTooltips(root);
  expect(root.querySelector("#a")!.getAttribute("title")).toBe("New file");
  expect(root.querySelector("#b")!.hasAttribute("title")).toBe(false);
  expect(root.querySelector("#c")!.getAttribute("title")).toBe("Other");
});

test("unnamedIconControls lists icon-only controls without a label or title", () => {
  const root = make(`<button id="a"></button><button id="b" aria-label="x"></button><div role="button" id="c"></div><button id="d">Go</button>`);
  expect(unnamedIconControls(root).map((e) => e.id)).toEqual(["a", "c"]);
});

test("buttons added later and label changes are picked up", async () => {
  const root = make("");
  const stop = mountLabelTooltips(root);
  const b = document.createElement("button");
  b.setAttribute("aria-label", "One");
  root.append(b);
  await Promise.resolve();
  await Promise.resolve();
  expect(b.getAttribute("title")).toBe("One");
  b.setAttribute("aria-label", "Two");
  await Promise.resolve();
  await Promise.resolve();
  expect(b.getAttribute("title")).toBe("Two");
  stop();
});
