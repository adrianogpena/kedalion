import { dashboardOpsStrings as S } from "@kedalion/strings";
import type { PanelCtx, PanelHandle, PanelRenderer, SourceState } from "../../types";
import { button, chip, clear, dot, h, hint, icon } from "./dom";
import { restartPod } from "./pods-actions";
import { buildSections, loadPodsLast, parseEntries, savePodsLast, type PodItem, type PodsPanelData } from "./pods-model";
import type { PodSideArg } from "./pod-side";

const TONE: Record<PodItem["tone"], string> = { err: "crit", warn: "warn", ok: "ok", muted: "", info: "info" };

interface ContextRow {
  name: string;
  namespace?: string;
}

function selectWrap(sel: HTMLElement): HTMLElement {
  const wrap = h("span", { class: "nc-input-wrap", "data-end": "" }, sel);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "nc-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#i-chevron-down");
  svg.append(use);
  wrap.append(svg);
  return wrap;
}

function openEntryDialog(ctx: PanelCtx): void {
  const overlay = h("div", { class: "ops-overlay", role: "dialog", "aria-label": S.podsAddTitle });
  const ctxSel = h("select", { class: "nc-input", id: "ops-pe-c" });
  const nsSel = h("select", { class: "nc-input", id: "ops-pe-n" });
  const pat = h("input", { class: "nc-input", id: "ops-pe-p", placeholder: S.podsPatternPlaceholder });
  const close = () => overlay.remove();

  const fillNs = async (context: string, want?: string) => {
    let list: string[] = [];
    try {
      const r = await ctx.act("namespaces", { context });
      if (Array.isArray(r)) list = r.filter((x): x is string => typeof x === "string");
    } catch {
      list = [];
    }
    clear(nsSel);
    for (const n of list) nsSel.append(h("option", n === want ? { selected: "" } : {}, n));
    if (want && list.includes(want)) nsSel.value = want;
  };

  ctxSel.addEventListener("change", () => void fillNs(ctxSel.value));
  const add = button(S.podsAdd, { class: "nc-btn", "data-variant": "primary", "data-act": "add" }, () => {
    const p = pat.value.trim();
    if (!p || !ctxSel.value || !nsSel.value) return;
    const cur = String(ctx.config.clusters ?? "").trim();
    const line = `${ctxSel.value} ${nsSel.value} ${p}`;
    void savePodsLast([ctxSel.value, nsSel.value]);
    void ctx.saveConfig({ clusters: cur ? `${cur}\n${line}` : line });
    close();
  });
  overlay.append(
    h(
      "div",
      { class: "ops-dialog" },
      h("h3", {}, S.podsAddTitle),
      h("label", { class: "ops-field", for: "ops-pe-c" }, S.podsContext, selectWrap(ctxSel)),
      h("label", { class: "ops-field", for: "ops-pe-n" }, S.podsNamespace, selectWrap(nsSel)),
      h("label", { class: "ops-field", for: "ops-pe-p" }, S.podsPattern, pat, h("small", {}, S.podsPatternHint)),
      h("div", { class: "ops-actions" }, button(S.podsCancel, { "data-act": "cancel" }, close), add),
    ),
  );
  document.body.append(overlay);

  void (async () => {
    let contexts: ContextRow[] = [];
    try {
      const r = (await ctx.act("contexts")) as { contexts?: ContextRow[] } | null;
      contexts = r?.contexts ?? [];
    } catch {
      contexts = [];
    }
    const last = await loadPodsLast().catch(() => undefined);
    for (const c of contexts) ctxSel.append(h("option", {}, c.name));
    const startCtx = last && contexts.some((c) => c.name === last[0]) ? last[0] : contexts[0]?.name;
    if (startCtx) {
      ctxSel.value = startCtx;
      await fillNs(startCtx, last && last[0] === startCtx ? last[1] : contexts.find((c) => c.name === startCtx)?.namespace);
    }
  })();
}

export const podsRenderer: PanelRenderer = {
  kind: "pods",
  mount(body: HTMLElement, ctx: PanelCtx): PanelHandle {
    let data: PodsPanelData | undefined;

    const openPod = (p: PodItem) => {
      const arg: PodSideArg = {
        context: p.context,
        namespace: p.namespace,
        pod: p.name,
        status: p.status,
        tone: p.tone,
        ready: p.ready,
        urls: p.urls,
        stream: (payload, onLine, signal) => ctx.stream("logs", payload, onLine, signal),
      };
      ctx.openSide("pod", arg);
    };

    const row = (p: PodItem): HTMLElement => {
      const meta = h(
        "div",
        { class: "nc-mrow-meta" },
        h("span", {}, S.podReady(p.ready)),
        h("span", { class: p.restarts > 5 ? "ops-tone-crit" : p.restarts > 0 ? "ops-tone-warn" : "" }, S.podRestarts(p.restarts)),
        ...p.urls.map((u) => h("span", {}, u.replace("https://", ""))),
      );
      const el = h(
        "div",
        { class: "nc-mrow ops-pod", "data-pod": p.name, role: "button", tabindex: "0" },
        dot(TONE[p.tone]),
        h("div", { class: "nc-mrow-main" }, h("b", { class: "ops-title ops-mono" }, p.name), meta),
        chip(p.status, TONE[p.tone]),
        button("", { class: "nc-btn", "data-act": "restart", title: S.podsRestart, "aria-label": S.podsRestart, "data-icon": "refresh" }, () => {
          void restartPod((a, pl) => ctx.act(a, pl), { context: p.context, namespace: p.namespace, name: p.name }).then((ok) => {
            if (ok) void ctx.refresh();
          });
        }),
      );
      el.addEventListener("click", () => openPod(p));
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") openPod(p);
      });
      return el;
    };

    const render = () => {
      clear(body);
      const entries = parseEntries(String(ctx.config.clusters ?? ""));
      if (!entries.length) {
        body.append(hint(S.podsNoEntries, S.podsNoEntriesHint));
        return;
      }
      const showHealthy = ctx.config.showHealthy !== false;
      const sections = buildSections(entries, data?.pods ?? []);
      for (const s of sections) {
        const st = data?.clusters.find((c) => c.context === s.context && c.namespace === s.namespace);
        const sec = h("section", { class: "ops-section", "data-cluster": s.key });
        sec.append(h("h4", { class: "ops-sec-head" }, icon("box"), s.key, !st && data ? h("span", { class: "nc-spin" }) : false));
        if (st?.error) {
          sec.append(
            h(
              "p",
              { class: "nc-host-note", "data-cerr": s.key, role: "alert" },
              icon(st.error.login ? "lock" : "alert"),
              h("span", {}, (st.error.login ? S.podsLoginRequired : "") + st.error.message),
            ),
          );
        } else if (!st) {
          sec.append(h("div", { class: "ops-skel" }, h("span", { class: "nc-skel" })));
        } else {
          if (!s.rows.some((r) => r.pods.length)) continue;
          for (const r of s.rows) {
            if (!r.pods.length) continue;
            sec.append(h("div", { class: "ops-muted ops-pattern" }, r.entry.pattern));
            for (const p of r.pods.filter((p) => showHealthy || !p.healthy)) {
              sec.append(row(p));
            }
          }
        }
        body.append(sec);
      }
      if (!body.childElementCount && data) body.append(h("div", { class: "ops-row ops-empty" }, S.podsNoMatch));
    };

    render();
    return {
      update(d: unknown, _state: SourceState | undefined) {
        data = d as PodsPanelData | undefined;
        render();
      },
      headerActions: () => [{ id: "pods-add", label: S.podsAddEntry, icon: "plus", run: () => openEntryDialog(ctx) }],
      menu: () => [{ id: "pods-add", label: S.podsAddEntry, run: () => openEntryDialog(ctx) }],
      destroy() {
        clear(body);
      },
    };
  },
};
