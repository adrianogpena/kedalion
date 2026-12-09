import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export function gen(dir: string, files = 1000) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let nextId = 0;
  const shared: string[] = [];
  let lines = 0;
  for (let f = 0; f < files; f++) {
    const n = 10 + Math.floor(rnd() * 491);
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const day = `2026-11-${String(1 + Math.floor(rnd() * 28)).padStart(2, "0")}`;
      if (rnd() < 0.5) {
        out.push(JSON.stringify({ type: "user", timestamp: `${day}T10:00:00Z`, message: { role: "user", content: "hello ".repeat(5) } }));
      } else {
        let id: string;
        if (shared.length && rnd() < 0.1) id = shared[Math.floor(rnd() * shared.length)];
        else {
          id = `msg_${nextId++}`;
          if (rnd() < 0.05) shared.push(id);
        }
        out.push(JSON.stringify({
          type: "assistant", timestamp: `${day}T10:00:01Z`,
          message: { id, role: "assistant", usage: { input_tokens: 10 + Math.floor(rnd() * 5000), output_tokens: 5 + Math.floor(rnd() * 2000) } },
        }));
      }
    }
    lines += n;
    writeFileSync(join(dir, `s${f}.jsonl`), out.join("\n") + "\n");
  }
  return { files, lines };
}

if (import.meta.main) console.log(gen(process.argv[2] ?? "./data"));
