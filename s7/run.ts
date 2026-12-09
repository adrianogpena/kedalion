import { Database } from "bun:sqlite";
import { rmSync, writeFileSync } from "node:fs";
import { gen } from "./gen";

const dir = "./data";
let dbPath = "./s7.db";
const genInfo = gen(dir, 1000);

let seq = 0;
function setup() {
  dbPath = `./s7-${seq++}.db`;
  for (const s of ["", "-wal", "-shm"]) rmSync(dbPath + s, { force: true });
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  db.exec(`
    CREATE TABLE session(path TEXT PRIMARY KEY, lines INT);
    CREATE TABLE file_offset(path TEXT PRIMARY KEY, offset INT);
    CREATE TABLE usage_message(account TEXT, msg_id TEXT, day TEXT, input INT, output INT, PRIMARY KEY(account,msg_id));
    CREATE INDEX usage_message_day ON usage_message(day);
    CREATE TABLE usage_day(account TEXT, day TEXT, input INT, output INT, PRIMARY KEY(account,day));
    CREATE TABLE tool_call(id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, name TEXT);
  `);
  return db;
}

const pct = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);

function totals(db: Database) {
  const m = db.query("SELECT COUNT(*) n, SUM(input) i, SUM(output) o FROM usage_message").get() as any;
  const d = db.query("SELECT SUM(input) i, SUM(output) o FROM usage_day").get() as any;
  return { msgs: m.n, msgIn: m.i, msgOut: m.o, dayIn: d.i, dayOut: d.o };
}

async function scan(db: Database, chunk: number, mode: "write" | "post") {
  const insTool = db.prepare("INSERT INTO tool_call(ts,name) VALUES(?,?)");
  const readDay = db.prepare("SELECT SUM(input) s FROM usage_day");
  const insMsg = db.prepare("INSERT OR IGNORE INTO usage_message(account,msg_id,day,input,output) VALUES(?,?,?,?,?)");
  const upOff = db.prepare("INSERT OR REPLACE INTO file_offset(path,offset) VALUES(?,?)");
  const upSess = db.prepare("INSERT OR REPLACE INTO session(path,lines) VALUES(?,?)");
  const recompute = db.prepare(
    "INSERT OR REPLACE INTO usage_day(account,day,input,output) SELECT account,day,SUM(input),SUM(output) FROM usage_message WHERE day=? GROUP BY account,day",
  );
  const lags: number[] = [];
  let busy = 0, other = 0, toolRows = 0, last = performance.now();
  const bump = (err: any) => {
    if (/SQLITE_BUSY|locked/i.test(String(err?.code) + String(err?.message))) busy++;
    else other++;
  };
  const timer = setInterval(() => {
    const now = performance.now();
    lags.push(Math.max(0, now - last - 10));
    last = now;
    try {
      insTool.run(now, "mcp_call");
      toolRows++;
      readDay.get();
    } catch (e) { bump(e); }
  }, 10);

  const t0 = performance.now();
  const worker = new Worker(new URL("./worker.ts", import.meta.url).href);
  await new Promise<void>((resolve) => {
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === "rows") {
        try {
          db.transaction(() => {
            const days = new Set<string>();
            for (const p of m.parsed) {
              for (const r of p.rows) { insMsg.run(r.account, r.msg_id, r.day, r.i, r.o); days.add(r.day); }
              upOff.run(p.f, p.size);
              upSess.run(p.f, p.rows.length);
            }
            for (const d of days) recompute.run(d);
          })();
        } catch (err) { bump(err); }
      } else if (m.type === "done") {
        busy += m.busy; other += m.other;
        resolve();
      }
    };
    worker.postMessage({ dbPath, dir, chunk, mode });
  });
  const ms = performance.now() - t0;
  clearInterval(timer);
  lags.push(Math.max(0, performance.now() - last - 10));
  worker.terminate();
  return { chunk, mode, ms: Math.round(ms), busy, other, toolRows, lagP50Ms: +pct(lags, 0.5).toFixed(2), lagP95Ms: +pct(lags, 0.95).toFixed(2), lagMaxMs: +Math.max(0, ...lags).toFixed(2), ticks: lags.length };
}

async function trial(chunk: number, mode: "write" | "post") {
  const db = setup();
  const first = await scan(db, chunk, mode);
  const before = totals(db);
  db.exec("DELETE FROM session; DELETE FROM file_offset;");
  const second = await scan(db, chunk, mode);
  const after = totals(db);
  const toolCalls = (db.query("SELECT COUNT(*) n FROM tool_call").get() as any).n;
  db.close();
  const totalsEqual = JSON.stringify(before) === JSON.stringify(after) && before.msgIn === before.dayIn && before.msgOut === before.dayOut;
  const fail = first.busy + second.busy > 0 || first.other + second.other > 0 || first.lagP95Ms > 100 || !totalsEqual;
  return { first, second, before, after, totalsEqual, toolCalls, fail };
}

const runs: any[] = [];
let r = await trial(100, "write");
console.log(JSON.stringify(r));
runs.push(r); console.log(JSON.stringify(r));
if (r.fail) { r = await trial(25, "write"); runs.push(r); }
if (r.fail) { r = await trial(25, "post"); runs.push(r); }
const final = runs[runs.length - 1];
const result = {
  files: genInfo.files, lines: genInfo.lines, bun: Bun.version,
  busy: final.first.busy + final.second.busy,
  lagP95Ms: final.first.lagP95Ms,
  totalsEqual: final.totalsEqual,
  chunk: final.first.chunk, mode: final.first.mode, pass: !final.fail,
  runs,
};
writeFileSync("./result.json", JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(0);
