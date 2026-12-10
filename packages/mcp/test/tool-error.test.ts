import { describe, expect, test } from "bun:test";
import { tool } from "@kedalion/contract";
import { defineModule } from "@kedalion/core";
import { z } from "zod";
import type { ToolCtx } from "../src/context";
import { TEXT_CAP, toolError } from "../src/registry";
import { createToolHarness } from "../src/testing";

const mk = (name: string, handler: () => unknown) =>
  tool<ToolCtx, z.ZodObject<any>>({
    name,
    title: name,
    description: name,
    input: z.object({}),
    annotations: { readOnlyHint: true },
    handler,
  });

const mod = defineModule({
  id: "data",
  tools: [
    mk("fail", () => toolError("Rows: 0\nNo such table")),
    mk("failbig", () => toolError("y".repeat(50_000), "Pass maxRows.")),
  ],
});

describe("toolError", () => {
  test("error result with the body as is", async () => {
    const h = createToolHarness([mod]);
    const r = await h.call("fail");
    expect(r.isError).toBe(true);
    expect(h.text(r)).toBe("Rows: 0\nNo such table");
  });

  test("cap and hint apply", async () => {
    const h = createToolHarness([mod]);
    const r = await h.call("failbig");
    expect(r.isError).toBe(true);
    const text = h.text(r);
    expect(text.length).toBe(TEXT_CAP);
    expect(text.endsWith("Pass maxRows.")).toBe(true);
  });
});
