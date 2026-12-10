import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { createIntegrationTools, docxText, newestPerFamily } from "../../src/ext/g14";
import { ctxOf, deps, fakeService, fakeSession, rec } from "../tools-page/fake";

const att = (id: string, filename: string, created: string, size = 1000, mimeType = "application/pdf") => ({ id, filename, mimeType, size, created });

function zip(name: string, content: string): Buffer {
  const data = deflateRawSync(Buffer.from(content));
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt16LE(nameBuf.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  const cdAt = local.length + nameBuf.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12);
  eocd.writeUInt32LE(cdAt, 16);
  return Buffer.concat([local, nameBuf, data, cd, nameBuf, eocd]);
}

const DOCX_XML = "<w:document><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:t>a</w:t></w:p></w:tc><w:tc><w:p><w:t>b</w:t></w:p></w:tc></w:tr></w:tbl></w:document>";

describe("attachment families", () => {
  test("newest per family, images never merge", () => {
    const fams = newestPerFamily([
      att("1", "Spec V.1.pdf", "2026-01-01T10:00:00"),
      att("2", "Spec V.2.pdf", "2026-01-02T10:00:00"),
      att("3", "Spec (1).pdf", "2026-01-03T10:00:00"),
      att("4", "shot.png", "2026-01-01T10:00:00", 5, "image/png"),
      att("5", "shot.png", "2026-01-01T10:00:00", 5, "image/png"),
    ]);
    expect(fams).toHaveLength(3);
    const spec = fams.find((f) => f.newest.filename.startsWith("Spec"));
    expect(spec?.newest.id).toBe("3");
    expect(spec?.older).toHaveLength(2);
  });

  test("docxText", () => {
    expect(docxText(zip("word/document.xml", DOCX_XML))).toBe("Hello\na | b");
    expect(() => docxText(Buffer.from("nope"))).toThrow("Not a zip file");
    expect(() => docxText(zip("other.xml", "x"))).toThrow("word/document.xml not found: not a .docx");
  });
});

describe("jira_attachments", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kd-jira-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const URL1 = "https://acme.atlassian.net/browse/PROJ-7";
  const attachments = [att("10", "Spec V.1.pdf", "2026-01-01T10:00:00"), att("11", "Spec V.2.pdf", "2026-01-02T10:00:00"), att("12", "Notes.docx", "2026-01-03T10:00:00", 3000, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")];

  function setup(reply: (expr: string) => unknown, tabs = [rec({ id: "t1", url: URL1, owner: "L1" })]) {
    const calls: string[] = [];
    const session = fakeSession((method, params) => {
      if (method !== "Runtime.evaluate") return {};
      calls.push(params.expression);
      return { result: { value: reply(params.expression) } };
    });
    const f = fakeService({ tabs, active: tabs[0]?.id, session, downloads: dir });
    (f.svc as any).profileWarning = () => "";
    const tool = createIntegrationTools(() => ({}), deps()).find((t) => t.name === "jira_attachments")!;
    const run = (args: Record<string, unknown>) => tool.handler(ctxOf("L1"), tool.input.parse(args)) as Promise<string>;
    return { f, calls, run };
  }

  const issueReply = (expr: string) => (expr.includes("/issue/") ? { status: 200, body: JSON.stringify({ fields: { attachment: attachments } }) } : { status: 404 });

  test("lists the newest of each family", async () => {
    const { run, calls } = setup(issueReply);
    const out = await run({});
    expect(out).toContain("PROJ-7: 2 documents (newest version of each)");
    expect(out).toContain("11  2026-01-02");
    expect(out).toContain("[newest of 2]");
    expect(out).toContain("(1 older versions hidden; all=true lists them)");
    expect(calls[0]).toContain("/rest/api/3/issue/PROJ-7");
  });

  test("all=true lists every attachment", async () => {
    const { run } = setup(issueReply);
    expect(await run({ all: true })).toContain("PROJ-7: 3 attachments");
  });

  test("no attachments", async () => {
    const { run } = setup(() => ({ status: 200, body: JSON.stringify({ fields: { attachment: [] } }) }));
    expect(await run({})).toBe("PROJ-7 has no attachments.");
  });

  test("404 on v3 falls back to v2 once, then not_found", async () => {
    const { run, calls } = setup((expr) => (expr.includes("/api/2/") ? { status: 200, body: JSON.stringify({ fields: { attachment: [] } }) } : { status: 404 }), [rec({ id: "t1", url: "https://one.atlassian.net/browse/PROJ-7" })]);
    expect(await run({ issue: "PROJ-8" })).toBe("PROJ-8 has no attachments.");
    expect(calls).toHaveLength(2);
    const two = setup(() => ({ status: 404 }), [rec({ id: "t1", url: "https://three.atlassian.net/browse/PROJ-7" })]);
    await expect(two.run({ issue: "PROJ-9" })).rejects.toThrow("Jira did not find PROJ-9.");
  });

  test("401 is login_required and notifies", async () => {
    const { run, f } = setup(() => ({ status: 401 }), [rec({ id: "t1", url: "https://two.atlassian.net/browse/PROJ-7" })]);
    await expect(run({ issue: "PROJ-1" })).rejects.toThrow("Jira /rest/api/3/issue/PROJ-1: HTTP 401");
    expect(f.notified).toEqual([{ tab: "t1", reason: "login" }]);
  });

  test("no matching tab", async () => {
    const { run } = setup(issueReply, [rec({ id: "t1", url: "https://other.example/" })]);
    await expect(run({})).rejects.toThrow("Open a Jira page (*.atlassian.net) in the browser first and sign in; this tool uses its session.");
  });

  test("bad issue key", async () => {
    const { run } = setup(issueReply, [rec({ id: "t1", url: "https://acme.atlassian.net/jira/dashboards" })]);
    await expect(run({})).rejects.toThrow("Pass issue (e.g. PROJ-123), or open a /browse/<KEY> page.");
  });

  test("relative dir rejected", async () => {
    const { run } = setup(issueReply);
    await expect(run({ get: "10", dir: "rel" })).rejects.toThrow("dir must be an absolute path");
  });

  test("get saves files with clash numbering, docx text and unknown ids", async () => {
    const docx = zip("word/document.xml", DOCX_XML);
    const { run } = setup((expr) => {
      if (expr.includes("/issue/")) return issueReply(expr);
      return { status: 200, data: (expr.includes("/content/12") ? docx : Buffer.from("pdf-bytes")).toString("base64") };
    });
    const out = await run({ get: "10,11,12,99", text: true });
    const base = join(dir, "kedalion", "jira", "PROJ-7");
    expect(out).toContain(`saved ${join(base, "Spec V.1.pdf")}`);
    expect(out).toContain(`saved ${join(base, "Spec V.2.pdf")}`);
    expect(out).toContain("FAILED 99: not an attachment of PROJ-7");
    expect(readFileSync(join(base, "Notes.txt"), "utf8")).toBe("Hello\na | b");
    expect(existsSync(join(base, "Notes.docx"))).toBe(true);
    const again = await run({ get: "10", dir: base });
    expect(again).toContain(join(base, "Spec V.1-2.pdf"));
  });
});
