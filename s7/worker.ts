import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

declare var self: Worker;

function parse(path: string) {
  const rows: { account: string; msg_id: string; day: string; i: number; o: number }[] = [];
  const text = readFileSync(path, "utf8");
  for (const line of text.split("\n")) {
    if (!line) continue;
    const j = JSON.parse(line);
    if (j.type !== "assistant" || !j.message?.id) continue;
    rows.push({ account: "acc", msg_id: j.message.id, day: String(j.timestamp).slice(0, 10), i: j.message.usage.input_tokens, o: j.message.usage.output_tokens });
  }
  return { rows, size: text.length };
}

self.onmessage = async (e: MessageEvent) => {
  const { dbPath, dir, chunk, mode } = e.data as { dbPath: string; dir: string; chunk: number; mode: "write" | "post" };
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort();
  const insMsg = db.prepare("INSERT OR IGNORE INTO usage_message(account,msg_id,day,input,output) VALUES(?,?,?,?,?)");
  const upOff = db.prepare("INSERT OR REPLACE INTO file_offset(path,offset) VALUES(?,?)");
  const upSess = db.prepare("INSERT OR REPLACE INTO session(path,lines) VALUES(?,?)");
  const recompute = db.prepare(
    "INSERT OR REPLACE INTO usage_day(account,day,input,output) SELECT account,day,SUM(input),SUM(output) FROM usage_message WHERE day=? GROUP BY account,day",
  );
  let busy = 0;
  let other = 0;
  for (let c = 0; c < files.length; c += chunk) {
    const slice = files.slice(c, c + chunk);
    if (mode === "write") {
      const parsed = slice.map((f) => ({ f, ...parse(join(dir, f)) }));
      try {
        db.transaction(() => {
          const days = new Set<string>();
          for (const p of parsed) {
            for (const r of p.rows) {
              insMsg.run(r.account, r.msg_id, r.day, r.i, r.o);
              days.add(r.day);
            }
            upOff.run(p.f, p.size);
            upSess.run(p.f, p.rows.length);
          }
          for (const d of days) recompute.run(d);
        })();
      } catch (err: any) {
        if (/SQLITE_BUSY|locked/i.test(String(err?.code) + String(err?.message))) busy++;
        else other++;
      }
    } else {
      const parsed = slice.map((f) => ({ f, ...parse(join(dir, f)) }));
      postMessage({ type: "rows", parsed });
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  db.close();
  postMessage({ type: "done", busy, other });
};
