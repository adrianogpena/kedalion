// g15: settings.json layouts, presets and connections, and every grid/*.json.
// Spec: import.md L39-42 (layouts, connections), L52-57 (daily, meeting, templates, tickets, timesheet, fx-history), L113-124 (seeded panel defaults).
import { layoutsSource } from "./dashboard-layouts";
import type { Counts, ImportContext, ImportSource } from "./types";

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 100000): string => (typeof v === "string" ? v.slice(0, max) : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CONNECTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

const GITHUB_API = "https://api.github.com";
const TODOIST_API = "https://api.todoist.com/api/v1";
const TYPES = ["jira", "github", "todoist"];

function localDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function dayStart(day: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getTime();
}

function cleanUrl(raw: string, type: string): string | undefined {
  const value = raw || (type === "github" ? GITHUB_API : type === "todoist" ? TODOIST_API : "");
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.href.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

interface PreparedConnection {
  id: string;
  type: string;
  name: string;
  baseUrl: string;
  user: string;
  tokenRef: string | null;
}

async function prepareConnections(raw: unknown, ctx: ImportContext, file: string): Promise<{ rows: PreparedConnection[]; read: number; skipped: number }> {
  const rows: PreparedConnection[] = [];
  let read = 0;
  let skipped = 0;
  const used = new Set<string>();
  for (const entry of list(raw)) {
    read++;
    if (!isRec(entry) || typeof entry.id !== "string" || !CONNECTION_ID.test(entry.id) || typeof entry.type !== "string" || !TYPES.includes(entry.type)) {
      ctx.drop(file, "connection with a missing or invalid id or type");
      skipped++;
      continue;
    }
    const baseUrl = cleanUrl(str(entry.baseUrl, 2000).trim(), entry.type);
    if (baseUrl === undefined) {
      ctx.drop(`${file}:${entry.id}`, "connection address is not a valid http(s) address");
      skipped++;
      continue;
    }
    const base = str(entry.name, 200).trim() || entry.type;
    let name = base;
    for (let n = 2; used.has(`${entry.type}\u0000${name}`); n++) name = `${base} (${n})`;
    used.add(`${entry.type}\u0000${name}`);
    const existing = ctx.db.get<{ id: string; token_ref: string | null }>("SELECT id, token_ref FROM dashboard_connection WHERE type = ? AND name = ?", [entry.type, name]);
    const id = existing?.id ?? ctx.newId();
    ctx.ids.set("dashboardConnection", entry.id, id);
    let tokenRef = existing?.token_ref ?? null;
    const token = str(entry.token, 4096);
    if (token) {
      tokenRef = `dashboardConnections:${id}:token`;
      await ctx.vault.set(tokenRef, token);
    }
    rows.push({ id, type: entry.type, name, baseUrl, user: str(entry.user, 200).trim(), tokenRef });
  }
  return { rows, read, skipped };
}

function connectionsSource(id: string, file: string, pick: (json: unknown) => unknown): ImportSource {
  return {
    id,
    file,
    async prepare(json, ctx): Promise<() => Counts> {
      const p = await prepareConnections(pick(json), ctx, file);
      return () => {
        let written = 0;
        let position = ctx.db.get<{ n: number }>("SELECT COALESCE(MAX(position), 0) AS n FROM dashboard_connection")?.n ?? 0;
        for (const r of p.rows) {
          const has = ctx.db.get<{ id: string }>("SELECT id FROM dashboard_connection WHERE id = ?", [r.id]);
          if (has) {
            ctx.db.run("UPDATE dashboard_connection SET name = ?, base_url = ?, user = ?, token_ref = ? WHERE id = ?", [r.name, r.baseUrl, r.user || null, r.tokenRef, r.id]);
          } else {
            position++;
            ctx.db.run("INSERT INTO dashboard_connection (id, type, name, position, base_url, user, token_ref) VALUES (?, ?, ?, ?, ?, ?, ?)", [
              r.id,
              r.type,
              r.name,
              position,
              r.baseUrl,
              r.user || null,
              r.tokenRef,
            ]);
          }
          written++;
        }
        return { read: p.read, written, skipped: p.skipped };
      };
    },
  };
}

/** A source whose parse is synchronous: `build` returns the counts and the statements to run. */
function gridSource(file: string, build: (json: unknown, ctx: ImportContext) => { read: number; skipped: number; run: (ctx: ImportContext) => number }): ImportSource {
  return {
    id: file,
    file,
    prepare(json, ctx) {
      const b = build(json, ctx);
      return () => ({ read: b.read, written: b.run(ctx), skipped: b.skipped });
    },
  };
}

const dailySource = gridSource("grid/daily.json", (json) => {
  const r = isRec(json) ? json : {};
  const rows: { kind: string; id: string; position: number; label: string; text: string; done: number }[] = [];
  let read = 0;
  let skipped = 0;
  list(r.todos).forEach((t, position) => {
    read++;
    if (!isRec(t) || !str(t.id) || !str(t.text).trim()) return void skipped++;
    rows.push({ kind: "todo", id: str(t.id), position, label: "", text: str(t.text).trim().slice(0, 200), done: t.done === true ? 1 : 0 });
  });
  list(r.snippets).forEach((s, position) => {
    read++;
    if (!isRec(s) || !str(s.id) || !str(s.label).trim() || !str(s.text)) return void skipped++;
    rows.push({ kind: "snippet", id: str(s.id), position, label: str(s.label).trim().slice(0, 40), text: str(s.text, 2000), done: 0 });
  });
  if (typeof r.scratch === "string") {
    read++;
    if (r.scratch) rows.push({ kind: "scratch", id: "scratch", position: 0, label: "", text: r.scratch.slice(0, 20000), done: 0 });
  }
  return {
    read,
    skipped,
    run: (ctx) => {
      for (const x of rows) {
        ctx.db.run(
          "INSERT INTO daily (kind, id, position, label, text, done) VALUES (?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(kind, id) DO UPDATE SET position = excluded.position, label = excluded.label, text = excluded.text, done = excluded.done",
          [x.kind, x.id, x.position, x.label, x.text, x.done],
        );
      }
      return rows.length;
    },
  };
});

const meetingSource = gridSource("grid/meeting.json", (json, ctx) => {
  const r = isRec(json) ? json : {};
  const spoken = isRec(r.spoken) ? r.spoken : {};
  const today = localDay(ctx.now());
  const lastReset = typeof r.lastReset === "string" && DAY.test(r.lastReset) ? r.lastReset : "";
  const names: { name: string; day: string }[] = [];
  let read = 0;
  let skipped = 0;
  for (const n of list(r.names)) {
    read++;
    if (typeof n !== "string" || !n.trim()) {
      skipped++;
      continue;
    }
    names.push({ name: n, day: spoken[n] === true && lastReset === today ? lastReset : "" });
  }
  return {
    read,
    skipped,
    run: (c) => {
      c.db.run("DELETE FROM meeting");
      names.forEach((x, position) => c.db.run("INSERT INTO meeting (position, name, spoken_day) VALUES (?, ?, ?)", [position, x.name, x.day]));
      return names.length;
    },
  };
});

const templatesSource = gridSource("grid/ticket-note-templates.json", (json) => {
  const raw = isRec(json) ? json.templates : undefined;
  const rows: { id: string; name: string; body: string }[] = [];
  let read = 0;
  let skipped = 0;
  for (const t of list(raw).slice(0, 50)) {
    read++;
    const id = isRec(t) ? str(t.id, 100) : "";
    const name = isRec(t) ? str(t.name, 100).trim() : "";
    if (!isRec(t) || !id || !name) {
      skipped++;
      continue;
    }
    rows.push({ id, name, body: str(t.body) });
  }
  const replace = Array.isArray(raw);
  return {
    read,
    skipped,
    run: (c) => {
      if (!replace) return 0;
      c.db.run("DELETE FROM note_template");
      rows.forEach((x, position) => c.db.run("INSERT INTO note_template (id, name, body, position) VALUES (?, ?, ?, ?)", [x.id, x.name, x.body, position]));
      return rows.length;
    },
  };
});

const ticketsSource = gridSource("grid/tickets.json", (json) => {
  const r = isRec(json) ? json : {};
  const rows: { id: string; kind: string; key: string; position: number; body: string }[] = [];
  let read = 0;
  let skipped = 0;
  list(r.tickets).forEach((t, index) => {
    read++;
    if (!isRec(t) || !str(t.id, 100) || !str(t.key, 100)) return void skipped++;
    const strings = (v: unknown, itemMax: number, max: number) => list(v).filter((x): x is string => typeof x === "string" && !!x).map((x) => x.slice(0, itemMax)).slice(0, max);
    const pcr = str(t.pcr, 200).match(/\d+/)?.[0] ?? "";
    const body: Rec = {
      description: str(t.description),
      ...(pcr ? { reference: pcr } : {}),
      status: str(t.status, 200),
      autoMove: typeof t.autoMove === "boolean" ? t.autoMove : null,
      podLinks: strings(t.podLinks, 500, 50),
      aliases: strings(t.aliases, 100, 50),
      ...(typeof t.notes === "string" && t.notes ? { notes: t.notes } : {}),
      ...(typeof t.movedAt === "number" ? { movedAt: t.movedAt } : {}),
      ...(typeof t.autoMovedAt === "number" ? { autoMovedAt: t.autoMovedAt } : {}),
      ...(typeof t.jiraMuted === "string" && t.jiraMuted ? { jiraMuted: t.jiraMuted.slice(0, 200) } : {}),
    };
    const order = typeof t.order === "number" && Number.isFinite(t.order) ? t.order : index;
    rows.push({ id: str(t.id, 100), kind: "ticket", key: str(t.key, 100), position: order, body: JSON.stringify(body) });
  });
  if (isRec(r.autoMoveMemory)) {
    for (const [key, v] of Object.entries(r.autoMoveMemory)) {
      read++;
      if (!key || !Array.isArray(v)) {
        skipped++;
        continue;
      }
      const rules = v.filter((x): x is string => typeof x === "string").slice(0, 10);
      rows.push({ id: `memory:${key.slice(0, 100)}`, kind: "memory", key: key.slice(0, 100), position: 0, body: JSON.stringify(rules) });
    }
  }
  for (const k of list(r.ignored).slice(0, 500)) {
    read++;
    if (typeof k !== "string" || !k) {
      skipped++;
      continue;
    }
    rows.push({ id: `ignored:${k.slice(0, 100)}`, kind: "ignored", key: k.slice(0, 100), position: 0, body: "" });
  }
  return {
    read,
    skipped,
    run: (c) => {
      for (const x of rows) {
        c.db.run(
          "INSERT INTO ticket (id, kind, key, position, body) VALUES (?, ?, ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, key = excluded.key, position = excluded.position, body = excluded.body",
          [x.id, x.kind, x.key, x.position, x.body],
        );
      }
      return rows.length;
    },
  };
});

/** Minutes of one ticket cell: a number is minutes, `{minutes}` minutes, `{hours}` hours. */
function minutesOf(cell: unknown): number | undefined {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
  if (isRec(cell)) {
    const m = n(cell.minutes);
    if (m !== undefined) return Math.round(m);
    const h = n(cell.hours);
    return h === undefined ? undefined : Math.round(h * 60);
  }
  const v = n(cell);
  return v === undefined ? undefined : Math.round(v);
}

const timesheetSource = gridSource("grid/timesheet.json", (json) => {
  const days = isRec(json) && isRec(json.days) ? json.days : {};
  const rows: { day: string; ticket: string; minutes: number }[] = [];
  let read = 0;
  let skipped = 0;
  for (const [day, table] of Object.entries(days)) {
    if (!DAY.test(day) || !isRec(table)) {
      read++;
      skipped++;
      continue;
    }
    for (const [ticket, cell] of Object.entries(table)) {
      read++;
      const minutes = minutesOf(cell);
      if (minutes === undefined || minutes < 1) {
        skipped++;
        continue;
      }
      rows.push({ day, ticket: ticket.slice(0, 200), minutes });
    }
  }
  return {
    read,
    skipped,
    run: (c) => {
      for (const x of rows) {
        c.db.run(
          "INSERT INTO timesheet_slot (file, source, ts_minute, ticket, minutes, session_path) VALUES (?, 'import', ?, ?, ?, NULL) " +
            "ON CONFLICT(file, ts_minute, ticket) DO UPDATE SET source = 'import', minutes = excluded.minutes, session_path = NULL",
          [`import:${x.day}`, Math.floor(dayStart(x.day) / 60000), x.ticket, x.minutes],
        );
      }
      return rows.length;
    },
  };
});

const fxSource = gridSource("grid/fx-history.json", (json) => {
  const rows: { pair: string; at: number; value: number; live: number }[] = [];
  let read = 0;
  let skipped = 0;
  if (isRec(json)) {
    for (const [pair, hist] of Object.entries(json)) {
      const last = new Map<string, { at: number; value: number; live: number }>();
      for (const u of isRec(hist) ? list(hist.updates) : []) {
        read++;
        const at = isRec(u) && typeof u.at === "string" ? Date.parse(u.at) : NaN;
        const value = isRec(u) ? u.value : undefined;
        if (!Number.isFinite(at) || typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
          skipped++;
          continue;
        }
        const day = localDay(at);
        const prev = last.get(day);
        if (!prev || at >= prev.at) last.set(day, { at, value, live: isRec(u) && u.live ? 1 : 0 });
      }
      for (const v of last.values()) rows.push({ pair, ...v });
    }
  }
  return {
    read,
    skipped: skipped + (read - skipped - rows.length),
    run: (c) => {
      for (const x of rows) c.db.run("INSERT OR REPLACE INTO fx_updates (pair, at, value, live) VALUES (?, ?, ?, ?)", [x.pair, x.at, x.value, x.live]);
      return rows.length;
    },
  };
});

export function dashboardImportSources(): ImportSource[] {
  return [
    layoutsSource(),
    connectionsSource("settings.json#connections", "settings.json", (j) => (isRec(j) ? j.connections : undefined)),
    connectionsSource("grid/connections.json", "grid/connections.json", (j) => j),
    dailySource,
    meetingSource,
    templatesSource,
    ticketsSource,
    timesheetSource,
    fxSource,
  ];
}
