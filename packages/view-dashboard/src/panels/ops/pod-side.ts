import { dashboardOpsStrings as S } from "@kedalion/strings";
import type { SideCtx, SideRenderer } from "../../types";
import { chip, clear, dot, errText, h, hint } from "./dom";
import { restartPod } from "./pods-actions";
import { levelOf, type LogLevel } from "./pods-model";

export interface PodSideArg {
  context: string;
  namespace: string;
  pod: string;
  status?: string;
  tone?: string;
  ready?: string;
  urls?: string[];
  /** The opening panel's `ctx.stream("logs", ...)`. */
  stream(payload: unknown, onLine: (line: unknown) => void, signal?: AbortSignal): Promise<void>;
}

type Tab = "ov" | "logs" | "desc";
const MAX_LINES = 5000;
const TONE: Record<string, string> = { err: "crit", warn: "warn", ok: "ok", muted: "", info: "info" };

const cpuText = (cores: number): string => `${Math.round(cores * 1000)}m`;
const memText = (b: number): string => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)}Gi` : `${Math.round(b / 2 ** 20)}Mi`);

interface Overview {
  containers?: { name: string; init: boolean; state: string; tone: string; image: string }[];
  conditions?: { type: string; status: string }[];
  events?: { type: string; reason: string; message: string; count: number; time: string }[];
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  totals?: { usage?: { cpu: number; memory: number }; requests?: { cpu: number; memory: number }; limits?: { cpu: number; memory: number } };
}

function fold(title: string, ...kids: (Node | string)[]): HTMLElement {
  const d = h("details", { class: "ops-fold", open: "" }, h("summary", {}, title));
  d.append(h("div", { class: "ops-fold-body" }, ...kids));
  return d;
}

export const podSideRenderer: SideRenderer = {
  type: "pod",
  mount(el: HTMLElement, arg: unknown, sctx: SideCtx) {
    const a = arg as PodSideArg;
    const ref = { context: a.context, namespace: a.namespace, name: a.pod };
    const payload = { context: a.context, namespace: a.namespace, pod: a.pod };
    let tab: Tab = "ov";
    let destroyed = false;
    let abort: AbortController | undefined;
    let tail = 500;
    let level: LogLevel | "all" = "all";
    let lines: string[] = [];
    let logStatus = "running";
    let logBox: HTMLElement | undefined;
    let statusChip: HTMLElement | undefined;
    let note: HTMLElement | undefined;

    sctx.setTitle(a.pod);
    const head = h("div", { class: "ops-sec" });
    const tabs = h("div", { class: "ops-tabs", role: "tablist" });
    const content = h("div", { class: "ops-content" });
    el.append(head, tabs, content);

    head.append(
      h("div", { class: "ops-chips" }, a.status ? chip(a.status, TONE[a.tone ?? ""] ?? "") : false, a.ready ? chip(S.podReady(a.ready)) : false),
      h("b", { class: "ops-mono ops-wrap" }, a.pod),
      h("span", { class: "ops-muted" }, `${a.context}/${a.namespace}`),
    );

    const stopLogs = () => {
      abort?.abort();
      abort = undefined;
    };

    const drawLogs = () => {
      if (!logBox) return;
      clear(logBox);
      for (const l of lines) {
        const lv = levelOf(l);
        if (level !== "all" && lv !== level) continue;
        logBox.append(h("span", { class: "ops-logl", "data-lvl": lv ?? "none" }, l, "\n"));
      }
      if (note) note.hidden = logStatus !== "restarting";
      if (statusChip) {
        statusChip.textContent = S.podLogStatus[logStatus as keyof typeof S.podLogStatus] ?? logStatus;
        statusChip.classList.toggle("nc-tone-info", logStatus !== "ended");
      }
    };

    const startLogs = () => {
      stopLogs();
      lines = [];
      logStatus = "running";
      const ac = new AbortController();
      abort = ac;
      void a
        .stream({ ...payload, tail }, (m) => {
          if (ac.signal.aborted) return;
          const msg = m as { lines?: string[]; status?: string; error?: string };
          if (Array.isArray(msg.lines)) {
            lines = lines.concat(msg.lines.map(String));
            if (lines.length > MAX_LINES) lines = lines.slice(-MAX_LINES);
          }
          if (msg.status) {
            logStatus = msg.status;
            if (msg.error) lines.push(msg.error);
          }
          drawLogs();
        }, ac.signal)
        .catch((e: unknown) => {
          if (ac.signal.aborted) return;
          logStatus = "ended";
          lines.push(errText(e, S.podsFailed));
          drawLogs();
        });
    };

    const showOverview = async () => {
      content.append(hint(S.podLoading));
      try {
        const r = (await sctx.act("pods", "detail", payload)) as { overview?: Overview } | null;
        if (destroyed || tab !== "ov") return;
        clear(content);
        const o = r?.overview ?? {};
        content.append(
          fold(
            S.podContainers,
            ...(o.containers ?? []).map((c) => h("div", { class: "ops-row" }, dot(TONE[c.tone] ?? ""), h("span", {}, c.name), h("span", { class: "ops-end" }, c.state))),
          ),
          fold(S.podConditions, ...(o.conditions ?? []).map((c) => h("div", { class: "ops-row" }, h("span", {}, c.type), h("span", { class: "ops-end" }, c.status)))),
          fold(
            S.podResources,
            ...(o.totals?.usage ? [h("div", { class: "ops-muted" }, S.podUsage(cpuText(o.totals.usage.cpu), memText(o.totals.usage.memory)))] : []),
            ...(o.totals?.requests?.cpu || o.totals?.limits?.cpu
              ? [
                  h(
                    "div",
                    {},
                    `cpu ${cpuText(o.totals?.requests?.cpu ?? 0)} / ${cpuText(o.totals?.limits?.cpu ?? 0)} · memory ${memText(o.totals?.requests?.memory ?? 0)} / ${memText(o.totals?.limits?.memory ?? 0)}`,
                  ),
                ]
              : []),
          ),
          fold(
            S.podEvents,
            ...(o.events ?? []).map((e) =>
              h("div", { class: "ops-row" }, dot(e.type === "Warning" ? "warn" : ""), h("div", { class: "ops-main" }, h("b", {}, e.reason), h("span", { class: "ops-muted" }, e.message)), h("span", { class: "ops-end" }, e.count > 1 ? `x${e.count}` : "")),
            ),
          ),
          fold(S.podLabels, ...Object.entries({ ...(o.labels ?? {}), ...(o.annotations ?? {}) }).map(([k, v]) => h("span", { class: "ops-mono ops-wrap ops-xs" }, `${k}=${v}`))),
        );
        const actions = h("div", { class: "ops-sec ops-actions" });
        const restart = h("button", { type: "button", class: "nc-btn", "data-act": "pod-restart" }, S.podsRestart);
        restart.addEventListener("click", () => {
          void restartPod((act, pl) => sctx.act("pods", act, pl), ref).then((ok) => {
            if (ok) sctx.close();
          });
        });
        actions.append(restart);
        content.append(actions);
      } catch (e) {
        if (!destroyed) {
          clear(content);
          content.append(hint(errText(e, S.podGone)));
        }
      }
    };

    const showLogs = () => {
      const lvl = h("select", { class: "nc-input", "data-log-level": "", "aria-label": S.podLevel });
      for (const x of ["all", "error", "warn", "info", "debug"]) lvl.append(h("option", x === level ? { selected: "" } : {}, x));
      lvl.addEventListener("change", () => {
        level = lvl.value as LogLevel | "all";
        drawLogs();
      });
      const tailIn = h("input", { class: "nc-input", "data-log-tail": "", type: "number", min: "0", max: "5000", value: String(tail) });
      tailIn.addEventListener("change", () => {
        const n = Number(tailIn.value);
        tail = Number.isFinite(n) ? Math.min(5000, Math.max(0, Math.round(n))) : 500;
        tailIn.value = String(tail);
        startLogs();
      });
      statusChip = chip(logStatus, "info");
      logBox = h("pre", { class: "ops-pre", role: "log" });
      content.append(
        h("div", { class: "ops-toolbar" }, lvl, h("label", { class: "ops-faint" }, S.podTail, tailIn), h("span", { class: "ops-end" }, statusChip)),
        logBox,
        (note = h("div", { class: "ops-foot", "data-restart-note": "" }, S.podLogRestarting)),
      );
      drawLogs();
      startLogs();
    };

    const showDescribe = async () => {
      content.append(hint(S.podLoading));
      try {
        const r = await sctx.act("pods", "describe", payload);
        if (destroyed || tab !== "desc") return;
        clear(content);
        content.append(h("pre", { class: "ops-pre" }, String(r ?? "")));
      } catch (e) {
        if (!destroyed) {
          clear(content);
          content.append(hint(errText(e, S.podsFailed)));
        }
      }
    };

    const select = (t: Tab) => {
      tab = t;
      stopLogs();
      logBox = undefined;
      statusChip = undefined;
      clear(content);
      for (const b of tabs.children) b.setAttribute("aria-selected", String(b.getAttribute("data-tab") === t));
      if (t === "ov") void showOverview();
      else if (t === "logs") showLogs();
      else void showDescribe();
    };

    for (const [id, label] of [["ov", S.podTabOverview], ["logs", S.podTabLogs], ["desc", S.podTabDescribe]] as const) {
      const b = h("button", { type: "button", role: "tab", class: "nc-tab", "data-tab": id }, label);
      b.addEventListener("click", () => select(id));
      tabs.append(b);
    }
    select("ov");

    return {
      destroy() {
        destroyed = true;
        stopLogs();
        clear(el);
      },
    };
  },
};
