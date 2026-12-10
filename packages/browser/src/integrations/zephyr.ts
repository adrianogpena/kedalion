// zephyr_cycle. Spec: browser.md L241-243. OLD: view-browser/src/server/mcp/tools-zephyr.ts.
import { z } from "zod";
import { browserError } from "../ext/g1";
import { ptool, readyService, resolveTab } from "../ext/g8";
import type { BrowserService, PageToolDeps } from "../types";
import { globToRegExp, keyFromUrl, readIntegrationsConfig } from "./settings";

interface ZSession {
  base: string;
  headers: Record<string, string>;
}

const API_ROOT = "/rest/tests/2.0";
const header = (h: Record<string, string>, name: string): string | undefined => Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1];

const NO_SESSION =
  "No Zephyr session found. Open a Zephyr page (a test player, or the Zephyr panel of a ticket) in the browser first; the token expires after a while, so reload the page if it did.";

/** Credentials of the newest non-OPTIONS request matching the API pattern in any tab's network log (newest tab first); never shown. */
export async function zephyrSession(service: BrowserService, apiUrlPattern: string): Promise<ZSession> {
  if (!apiUrlPattern.trim()) throw browserError("login_required", NO_SESSION);
  const re = globToRegExp(apiUrlPattern.trim());
  for (const t of [...service.list()].reverse()) {
    const net = service.events(t.id)?.network;
    if (!net) continue;
    const hit = net
      .entries({ limit: 1000 })
      .filter((e) => e.method !== "OPTIONS" && re.test(e.url) && e.url.includes(`${API_ROOT}/`))
      .at(-1);
    if (!hit) continue;
    const d = await net.detail(hit.id, {});
    const auth = d ? header(d.requestHeaders, "authorization") : undefined;
    if (!d || !auth) continue;
    const headers: Record<string, string> = { authorization: auth, accept: "application/json" };
    for (const name of ["jira-project-id", "origin", "referer"]) {
      const v = header(d.requestHeaders, name);
      if (v) headers[name] = v;
    }
    return { base: hit.url.slice(0, hit.url.indexOf(`${API_ROOT}/`) + API_ROOT.length), headers };
  }
  throw browserError("login_required", NO_SESSION);
}

async function get<T>(s: ZSession, path: string): Promise<T> {
  const r = await fetch(`${s.base}${path}`, { headers: s.headers });
  const bare = path.split("?")[0];
  if (r.status === 401 || r.status === 403) throw browserError("login_required", `Zephyr answered ${r.status} for ${bare} (the token expired: reload the Zephyr page in the browser)`);
  if (r.status === 404) throw browserError("not_found", `Zephyr did not find ${bare}.`);
  if (!r.ok) throw browserError("nav_failed", `Zephyr answered ${r.status} for ${bare}`);
  return (await r.json()) as T;
}

export const plain = (html: string | undefined): string =>
  (html ?? "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

interface Item {
  id: number;
  index: number;
  $lastTestResult?: { executionDate?: string; testResultStatusId?: number; testCase?: { key: string; name: string; objective?: string; precondition?: string } };
}
interface Step {
  index: number;
  description?: string;
  expectedResult?: string;
  testData?: string;
  comment?: string;
  testResultStatusId?: number;
}
interface Result {
  key?: string;
  comment?: string;
  executionDate?: string;
  testResultStatusId?: number;
  testScriptResults?: Step[];
}

const STEP_FIELDS = "id,key,testResultStatusId,executionDate,comment,testScriptResults(id,testResultStatusId,executionDate,comment,index,description,expectedResult,testData)";

/** Common name prefix of the listed names: removed only when over 12 chars and cut at " - ", ": " or a space. */
export function commonPrefix(names: string[]): string {
  let prefix = names.length > 1 ? names.reduce((p, x) => {
    let i = 0;
    while (i < p.length && p[i] === x[i]) i++;
    return p.slice(0, i);
  }) : "";
  prefix = prefix.length > 12 ? prefix.slice(0, Math.max(prefix.lastIndexOf(" - ") + 3, prefix.lastIndexOf(": ") + 2, prefix.lastIndexOf(" ") + 1)) : "";
  return prefix;
}

export function createZephyrTools(config: () => Record<string, unknown>, _deps: PageToolDeps) {
  return [
    ptool({
      name: "zephyr_cycle",
      title: "Zephyr cycle",
      description:
        "Read a Zephyr Scale test cycle (Jira test player) without loading every test case. Needs a Zephyr page open in the browser (reuses its session; the token is never shown). Without item: the cycle and one line per test case (number, key, name, status, date). With item (number in the list, test case key such as PROJ-T123, or run item id): that case with objective, precondition and its steps (description, expected result, test data, comment, status). cycle defaults to the key in the tab URL (.../testPlayer/PROJ-R1).",
      input: z.object({
        cycle: z.string().optional().describe("Test cycle key, e.g. PROJ-R1; default the one in the tab URL."),
        item: z.string().optional().describe("Number in the list, test case key or run item id: show that case with its steps."),
        tab: z.string().optional().describe("Tab id from browser_tabs whose URL names the cycle; default the active tab."),
        status: z.string().optional().describe('List only test cases with this status (e.g. Fail, Blocked, "Not Executed"), case-insensitive; comma separated. The list is compact (common name prefix removed, no item ids).'),
      }),
      annotations: { readOnlyHint: true },
      async handler(ctx, a) {
        const cfg = readIntegrationsConfig(config()).zephyr;
        const service = await readyService();
        let key = a.cycle?.trim();
        if (!key) {
          const rec = await resolveTab(ctx, a.tab, "read", { skipGuard: true });
          key = keyFromUrl(rec.url, cfg.playerPath, cfg.cycleKeyPattern);
        } else if (!new RegExp(cfg.cycleKeyPattern).test(key)) key = undefined;
        if (!key) throw browserError("invalid_args", "Pass cycle (e.g. PROJ-R1), or make the tab show a Zephyr test player.");
        const s = await zephyrSession(service, cfg.apiUrlPattern);
        const run = await get<{ id: number; key: string; name: string; projectId: number }>(s, `/testrun/${encodeURIComponent(key)}?fields=id,key,name,projectId`);
        const [items, statuses] = await Promise.all([
          get<{ testRunItems: Item[]; total: number }>(s, `/testrun/${run.id}/testrunitems?fields=id,index,issueCount,$lastTestResult`),
          get<{ id: number; name: string }[]>(s, `/project/${run.projectId}/testresultstatus`),
        ]);
        const status = (id?: number) => statuses.find((x) => x.id === id)?.name ?? "Not Executed";
        const rows = items.testRunItems.map((it, i) => ({ n: i + 1, it, tc: it.$lastTestResult?.testCase }));
        const want = a.item?.trim();
        if (!want) {
          const wanted = (a.status ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
          const shown = wanted.length ? rows.filter(({ it }) => wanted.includes(status(it.$lastTestResult?.testResultStatusId).toLowerCase())) : rows;
          const prefix = commonPrefix(shown.map(({ tc }) => tc?.name ?? ""));
          const lines = shown.map(({ n, it, tc }) => `${n}. ${tc?.key ?? "?"} ${(tc?.name ?? "").slice(prefix.length)} - ${status(it.$lastTestResult?.testResultStatusId)}${it.$lastTestResult?.executionDate ? ` (${it.$lastTestResult.executionDate.slice(0, 10)})` : ""}`);
          const counts = new Map<string, number>();
          for (const { it } of rows) {
            const st = status(it.$lastTestResult?.testResultStatusId);
            counts.set(st, (counts.get(st) ?? 0) + 1);
          }
          const summary = [...counts].map(([k, v]) => `${v} ${k}`).join(", ");
          return `${run.key} ${run.name}\n${items.total} test cases (${summary})${wanted.length ? `; ${shown.length} with status ${wanted.join("/")}` : ""}${prefix ? `\nCommon name prefix: "${prefix.trim()}"` : ""}\n${lines.join("\n")}`;
        }
        const row = rows.find(({ n, it, tc }) => String(n) === want || tc?.key === want || String(it.id) === want);
        if (!row) throw browserError("not_found", `No test case "${want}" in ${run.key}. Use a number 1-${rows.length}, a test case key or a run item id.`);
        const results = await get<Result[]>(s, `/testrun/${run.id}/testresults?fields=${encodeURIComponent(STEP_FIELDS)}&itemId=${row.it.id}`);
        const r = results.at(-1);
        const steps = [...(r?.testScriptResults ?? [])].sort((x, y) => x.index - y.index);
        const out = [`${run.key} #${row.n} ${row.tc?.key ?? ""} ${row.tc?.name ?? ""}`, `Status: ${status(r?.testResultStatusId ?? row.it.$lastTestResult?.testResultStatusId)}${r?.executionDate ? `, executed ${r.executionDate}` : ""}`];
        if (row.tc?.objective) out.push(`Objective: ${plain(row.tc.objective)}`);
        if (row.tc?.precondition) out.push(`Precondition: ${plain(row.tc.precondition)}`);
        if (r?.comment) out.push(`Comment: ${plain(r.comment)}`);
        for (const st of steps) {
          out.push(`Step ${st.index + 1} [${status(st.testResultStatusId)}]: ${plain(st.description)}`);
          if (st.testData) out.push(`  Data: ${plain(st.testData)}`);
          if (st.expectedResult) out.push(`  Expected: ${plain(st.expectedResult)}`);
          if (st.comment) out.push(`  Comment: ${plain(st.comment)}`);
        }
        if (!steps.length) out.push("(no step results)");
        return { text: out.join("\n"), hint: "Ask for one test case at a time." };
      },
    }),
  ];
}
