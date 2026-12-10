import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { createAgentsProjects, listSkillsPage, searchSessions } from "../../src/ext/g14";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "agtree-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("agents projects", () => {
  test("add validates the folder, un-hides, remove hides, suggestions", async () => {
    const root = tmp();
    const a = join(root, "Alpha");
    const b = join(root, "Beta");
    mkdirSync(a);
    mkdirSync(b);
    const db = openDb(":memory:");
    for (const m of agentsMigrations) m.up(db);
    const p = createAgentsProjects({ db, coreProjects: async () => [{ name: "Alpha core", path: a }, { name: "Beta core", path: b + "/" }] });
    expect(p.list()).toEqual([]);
    expect(await p.add(join(root, "missing"))).toEqual({ ok: false, error: "badProjectPath" });
    expect((await p.suggestions()).map((x) => x.name)).toEqual(["Alpha core", "Beta core"]);
    expect(await p.add(a + "/")).toEqual({ ok: true });
    const l = p.list();
    expect(l).toHaveLength(1);
    expect(l[0]!.name).toBe("Alpha core");
    expect((await p.suggestions()).map((x) => x.name)).toEqual(["Beta core"]);
    expect(p.remove("nope")).toBe(false);
    expect(p.remove(l[0]!.key)).toBe(true);
    expect(p.remove(l[0]!.key)).toBe(false);
    expect(p.list()).toEqual([]);
    expect((await p.suggestions()).length).toBe(2);
    expect(await p.add(a)).toEqual({ ok: true });
    expect(p.list()).toHaveLength(1);
    await p.add(b);
    expect(p.list().map((x) => x.position)).toEqual([0, 1]);
  });

  test("name falls back to the last segment", async () => {
    const root = tmp();
    const a = join(root, "Gamma");
    mkdirSync(a);
    const db = openDb(":memory:");
    for (const m of agentsMigrations) m.up(db);
    const p = createAgentsProjects({ db, coreProjects: async () => [] });
    await p.add(a);
    expect(p.list()[0]!.name).toBe("Gamma");
  });
});

const line = (o: object) => JSON.stringify(o);

describe("searchSessions", () => {
  test("first match per session, snippet +-60, abort, empty query", async () => {
    const root = tmp();
    const filler = "word ".repeat(30);
    const f1 = join(root, "s1.jsonl");
    writeFileSync(
      f1,
      [
        line({ type: "user", message: { content: "<system-reminder>needle</system-reminder>" } }),
        line({ type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "needle side" }] } }),
        line({ type: "assistant", message: { content: [{ type: "tool_use", name: "x" }, { type: "text", text: `${filler}NeEdLe${filler}` }] } }),
        line({ type: "user", message: { content: "needle later" } }),
      ].join("\n"),
    );
    const f2 = join(root, "s2.jsonl");
    writeFileSync(f2, line({ type: "user", message: { content: "short needle here" } }));
    const f3 = join(root, "s3.jsonl");
    writeFileSync(f3, line({ type: "user", message: { content: "nothing" } }));
    const files = [
      { sessionId: "s1", path: f1 },
      { sessionId: "gone", path: join(root, "none.jsonl") },
      { sessionId: "s2", path: f2 },
      { sessionId: "s3", path: f3 },
    ];
    const hits: { sessionId: string; snippet: string }[] = [];
    for await (const h of searchSessions(files, "  needle ", new AbortController().signal)) hits.push(h);
    expect(hits.map((h) => h.sessionId)).toEqual(["s1", "s2"]);
    const snip = hits[0]!.snippet;
    expect(snip.startsWith("...")).toBe(true);
    expect(snip.endsWith("...")).toBe(true);
    expect(snip.replace(/\.\.\./g, "").length).toBeLessThanOrEqual(60 + 6 + 60);
    expect(snip).toContain("NeEdLe");
    expect(hits[1]!.snippet).toBe("short needle here");

    const none: unknown[] = [];
    for await (const h of searchSessions(files, "   ", new AbortController().signal)) none.push(h);
    expect(none).toEqual([]);

    const ac = new AbortController();
    const got: string[] = [];
    for await (const h of searchSessions(files, "needle", ac.signal)) {
      got.push(h.sessionId);
      ac.abort();
    }
    expect(got).toEqual(["s1"]);
  });
});

describe("listSkillsPage", () => {
  test("global and project, shadowing, state, sorting, missing dirs", async () => {
    const root = tmp();
    const cfg = join(root, "cfg");
    const proj = join(root, "proj");
    expect(await listSkillsPage(join(root, "nothing"))).toEqual([]);
    const skill = (base: string, name: string, fm: string) => {
      mkdirSync(join(base, "skills", name), { recursive: true });
      writeFileSync(join(base, "skills", name, "SKILL.md"), `---\n${fm}\n---\nbody`);
    };
    skill(cfg, "zeta", "description: >\n  folded\n  text\nargument-hint: <x>");
    skill(cfg, "Alpha", 'name: "Alpha"\ndescription: A\ndisable-model-invocation: true');
    skill(cfg, "shadow", "description: global one");
    skill(cfg, "off", "description: o");
    writeFileSync(join(cfg, "settings.json"), JSON.stringify({ skillOverrides: { off: "off", zeta: "name-only" } }));
    mkdirSync(join(cfg, "agents", "multi"), { recursive: true });
    writeFileSync(join(cfg, "agents", "bee.md"), "---\ndescription: bee\nmodel: opus\n---");
    writeFileSync(join(cfg, "agents", "multi", "a.agent.md"), "---\ndescription: a\n---");
    writeFileSync(join(cfg, "agents", "multi", "b.agent.md"), "---\ndescription: b\n---");
    skill(join(proj, ".claude"), "shadow", "description: project one");
    mkdirSync(join(proj, ".claude", "agents"), { recursive: true });
    writeFileSync(join(proj, ".claude", "agents", "bee.md"), "---\ndescription: project bee\n---");

    const global = await listSkillsPage(cfg);
    expect(global.map((r) => r.name)).toEqual(["Alpha", "bee", "off", "shadow", "zeta"]);
    const by = (n: string, rows = global) => rows.find((r) => r.name === n)!;
    expect(by("Alpha").state).toBe("user-invocable-only");
    expect(by("off").state).toBe("off");
    expect(by("zeta").state).toBe("name-only");
    expect(by("zeta").description).toBe("folded text");
    expect(by("zeta").details.fields["argument-hint"]).toBe("<x>");
    expect(by("shadow").state).toBe("on");
    expect(by("bee").details.fields.model).toBe("opus");
    expect(by("bee").kind).toBe("agent");

    const scoped = await listSkillsPage(cfg, proj);
    expect(by("shadow", scoped)).toMatchObject({ source: "project", description: "project one" });
    expect(by("bee", scoped)).toMatchObject({ source: "project", description: "project bee" });
    expect(scoped.filter((r) => r.name === "shadow")).toHaveLength(1);
    expect(by("Alpha", scoped).source).toBe("global");
  });
});
