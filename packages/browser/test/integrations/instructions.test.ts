import { describe, expect, test } from "bun:test";
import { browserInstructions } from "../../src/ext/g14";

describe("browser instructions", () => {
  const text = browserInstructions(null);

  test("keeps the ported paragraphs", () => {
    for (const head of ["Workflow", "Reading sites (articles, wikis, guides)", "Driving pages", "Embedded apps (Jira marketplace apps, Forge custom UI)"]) expect(text).toContain(head);
  });

  test("tab rules, browser_close and force", () => {
    expect(text).toContain("a call without a tab id uses your own most recent tab");
    expect(text).toContain("browser_close");
    expect(text).toContain("force=true only when the user asked");
    expect(text).toContain("Never touch the user's tabs");
  });

  test("site knowledge paragraph", () => {
    expect(text).toContain("read the Site knowledge block first");
    expect(text).toContain("browser_notes action=allow only when the user asked");
    expect(text).toContain("never put credentials in them");
  });

  test("neutral examples, file addresses, same text for any project", () => {
    expect(text).toContain("PROJ-R1");
    expect(text).not.toContain("VWDE");
    expect(text).not.toContain("smartbear");
    expect(text).toContain("file:///");
    expect(browserInstructions("p1")).toBe(text);
  });
});
