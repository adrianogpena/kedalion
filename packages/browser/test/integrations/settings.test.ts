import { describe, expect, test } from "bun:test";
import { buildConfigSchema, defaultsOf, parseConfig } from "@kedalion/contract";
import { createIntegrationTools, globToRegExp, hostMatches, integrationsSettings, keyFromUrl, readIntegrationsConfig } from "../../src/ext/g14";
import { deps } from "../tools-page/fake";

describe("integrations settings", () => {
  const schema = buildConfigSchema(integrationsSettings());

  test("defaults", () => {
    const c = defaultsOf(schema) as any;
    expect(c.integrations.jira).toEqual({ hostPattern: "*.atlassian.net", issueKeyPattern: "^[A-Z][A-Z0-9]+-\\d+$", browsePath: "/browse/<KEY>" });
    expect(c.integrations.zephyr).toEqual({ apiUrlPattern: "", cycleKeyPattern: "^[A-Z][A-Z0-9]+-R\\d+$", playerPath: "/testPlayer/<KEY>" });
  });

  test("invalid regex rejected at save", () => {
    const r = parseConfig({ integrations: { jira: { issueKeyPattern: "(" } } }, schema);
    expect(r.ok).toBe(false);
    const ok = parseConfig({ integrations: { zephyr: { apiUrlPattern: "https://*/rest/*" } } }, schema);
    expect(ok.ok).toBe(true);
  });

  test("readIntegrationsConfig applies defaults for missing or bad values", () => {
    const c = readIntegrationsConfig({ integrations: { jira: { hostPattern: "jira.example.com", issueKeyPattern: "(" } } });
    expect(c.jira.hostPattern).toBe("jira.example.com");
    expect(c.jira.issueKeyPattern).toBe("^[A-Z][A-Z0-9]+-\\d+$");
    expect(c.zephyr.playerPath).toBe("/testPlayer/<KEY>");
    expect(readIntegrationsConfig({}).jira.hostPattern).toBe("*.atlassian.net");
  });

  test("glob and host matching", () => {
    expect(globToRegExp("*.atlassian.net").test("Acme.Atlassian.net")).toBe(true);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
    expect(hostMatches("https://acme.atlassian.net/browse/X-1", "*.atlassian.net")).toBe(true);
    expect(hostMatches("https://evil.example/", "*.atlassian.net")).toBe(false);
    expect(hostMatches("https://acme.atlassian.net/", "")).toBe(false);
  });

  test("keyFromUrl", () => {
    expect(keyFromUrl("https://x.net/browse/PROJ-123?a=1", "/browse/<KEY>", "^[A-Z][A-Z0-9]+-\\d+$")).toBe("PROJ-123");
    expect(keyFromUrl("https://x.net/browse/nope", "/browse/<KEY>", "^[A-Z][A-Z0-9]+-\\d+$")).toBeUndefined();
    expect(keyFromUrl("https://x.net/testPlayer/PROJ-R12", "/testPlayer/<KEY>", "^[A-Z][A-Z0-9]+-R\\d+$")).toBe("PROJ-R12");
    expect(keyFromUrl("https://x.net/other", "/testPlayer/<KEY>", ".*")).toBeUndefined();
  });

  test("createIntegrationTools names and hints", () => {
    const tools = createIntegrationTools(() => ({}), deps());
    expect(tools.map((t) => t.name)).toEqual(["jira_attachments", "zephyr_cycle"]);
    expect(tools.map((t) => t.annotations?.readOnlyHint)).toEqual([false, true]);
  });
});
