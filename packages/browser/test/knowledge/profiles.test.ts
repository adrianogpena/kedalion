import { describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import { browserMigrations, createBrowserStores } from "../../src/ext/g1";
import { memberMatches, parseProfileLine, parseProfiles, resolveKey } from "../../src/knowledge/sites";

const PROFILES = parseProfiles([
  "Miles RIA = https://milespodman16.sofico.be/ http://localhost:8180/milesria/ https://bepodmanvw01.sofico.be/TEST_VWDE_PAL/milesria/",
]);

function stores(profiles = PROFILES) {
  const db = openDb(":memory:");
  for (const m of browserMigrations()) m.up(db);
  return createBrowserStores(db, () => profiles);
}

describe("profile parsing", () => {
  test("a line becomes a name and its URL prefixes", () => {
    expect(parseProfileLine("A = http://h/x/ https://y/")).toEqual({ name: "A", members: ["http://h/x/", "https://y/"] });
  });
  test("malformed lines are dropped", () => {
    expect(parseProfiles(["no equals", " = http://h/", "A = notaurl", "A ="])).toEqual([]);
  });
});

describe("member matching", () => {
  test("path prefix respects segment boundaries", () => {
    expect(memberMatches("http://h/app", "http://h/app/page?x=1")).toBe(true);
    expect(memberMatches("http://h/app", "http://h/apple")).toBe(false);
    expect(memberMatches("http://h/app/", "http://h/app/a")).toBe(true);
    expect(memberMatches("http://h/app/", "http://h/other")).toBe(false);
  });
  test("resolves to the profile key or the origin", () => {
    expect(resolveKey(PROFILES, "http://localhost:8180/milesria/ria.jsp?a=1")).toBe("profile:Miles RIA");
    expect(resolveKey(PROFILES, "http://localhost:8180/other/")).toBe("http://localhost:8180");
    expect(resolveKey(PROFILES, "https://milespodman16.sofico.be")).toBe("https://milespodman16.sofico.be");
    expect(resolveKey(PROFILES, "profile:Miles RIA")).toBe("profile:Miles RIA");
  });
});

describe("shared stores", () => {
  test("a note saved on one member shows on the others", () => {
    const s = stores();
    s.notes.put("https://milespodman16.sofico.be/", "login", "use SSO");
    expect(s.notes.get("http://localhost:8180/milesria/x", "login")?.text).toBe("use SSO");
    expect(s.notes.list("https://bepodmanvw01.sofico.be/TEST_VWDE_PAL/milesria/a").map((r) => r.name)).toEqual(["login"]);
    expect(s.notes.list()[0]?.origin).toBe("profile:Miles RIA");
  });
  test("targets and extractors are shared too", () => {
    const s = stores();
    s.targets.set("http://localhost:8180/milesria/", "quicknav", { label: "Quick navigation" });
    expect(s.targets.get("https://milespodman16.sofico.be/", "quicknav")?.label).toBe("Quick navigation");
    s.extractors.put("https://milespodman16.sofico.be/", "row", "[]");
    expect(s.extractors.get("http://localhost:8180/milesria/", "row")?.text).toBe("[]");
  });
  test("a page outside every member keeps its own origin", () => {
    const s = stores();
    s.notes.put("http://localhost:8180/other/", "a", "x");
    expect(s.notes.get("http://localhost:8180/milesria/", "a")).toBeUndefined();
    expect(s.notes.list("http://localhost:8180")[0]?.origin).toBe("http://localhost:8180");
  });
  test("adopt moves origin rows into the profile and keeps existing names", () => {
    const s = stores([]);
    s.notes.put("https://milespodman16.sofico.be", "old", "o");
    s.notes.put("https://milespodman16.sofico.be", "dup", "from origin");
    s.notes.put("profile:Miles RIA", "dup", "from profile");
    s.targets.set("https://milespodman16.sofico.be", "quicknav", { label: "Quick navigation" });
    expect(s.adopt("https://milespodman16.sofico.be", "profile:Miles RIA")).toBe(2);
    expect(s.notes.get("profile:Miles RIA", "old")?.text).toBe("o");
    expect(s.notes.get("profile:Miles RIA", "dup")?.text).toBe("from profile");
    expect(s.notes.list("https://milespodman16.sofico.be")).toEqual([]);
    expect(s.targets.get("profile:Miles RIA", "quicknav")?.label).toBe("Quick navigation");
  });
});
