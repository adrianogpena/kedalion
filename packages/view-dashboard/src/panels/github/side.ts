import { dashboardGithubStrings as S } from "@kedalion/strings";
import type { SideCtx, SideRenderer } from "../../types";
import { ago, chip, clear, copyText, dot, errText, h, openUrl } from "./dom";
import type { IssueSideArg, PrExtra, PrItem, PrSideArg } from "./model";
import { prChip, reviewChip } from "./prs";

export function fold(title: string, ...kids: (Node | string)[]): HTMLElement {
  const d = h("details", { class: "gj-fold", open: "" }, h("summary", {}, title));
  d.append(...kids);
  return d;
}

export function kv(rows: [string, Node | string | undefined][]): HTMLElement {
  const dl = h("dl", { class: "gj-kv" });
  for (const [k, v] of rows) if (v !== undefined && v !== "") dl.append(h("dt", {}, k), h("dd", {}, v));
  return dl;
}

const CHECK_TONE = { success: "ok", failure: "crit", pending: "info", neutral: "" } as const;

const btn = (label: string, attrs: Record<string, string>, run: () => void): HTMLButtonElement => {
  const b = h("button", { type: "button", class: "nc-btn", "data-size": "sm", ...attrs }, label);
  b.addEventListener("click", run);
  return b;
};

function overview(pr: PrItem, sctx: SideCtx): HTMLElement[] {
  const labels = h("span", { class: "gj-labels" }, ...pr.labels.map((l) => chip(l)));
  const link = pr.url || "";
  const track = btn(S.side.track, { "data-track": "" }, () => {
    void sctx
      .act("github-tracked", "track", { ref: `${pr.repo}#${pr.number}` })
      .then(() => {
        track.textContent = S.side.tracked;
        track.disabled = true;
      })
      .catch(() => {});
  });
  return [
    fold(
      S.side.details,
      kv([
        [S.side.branch, `${pr.branch} → ${pr.base}`],
        [S.side.sizeLabel, S.size(pr.additions, pr.deletions, pr.files)],
        [S.side.merge, pr.merge],
        [S.side.ticket, pr.ticket ? pr.ticket + (pr.linked ? S.side.onBoard : "") : "—"],
        [S.side.labels, pr.labels.length ? labels : "—"],
      ]),
    ),
    fold(
      S.side.checks(pr.checks.passed, pr.checks.total),
      ...(pr.checkList.length
        ? pr.checkList.map((c) => h("div", { class: "gj-line", "data-check": c.name }, dot(CHECK_TONE[c.state] ?? ""), h("span", { class: "gj-mono" }, c.name), h("span", { class: "gj-end gj-faint" }, c.state)))
        : [h("span", { class: "gj-faint" }, S.side.noChecks)]),
    ),
    fold(S.side.reviews, h("div", {}, S.side.approvals(pr.approvals.current.length, pr.approvals.outdated.length)), h("div", {}, S.side.threadsLine(pr.threads, pr.comments))),
    h("div", { class: "gj-actions" }, btn(S.side.openInBrowser, { "data-open": "" }, () => openUrl(link)), btn(S.side.copyLink, { "data-copy": "" }, () => copyText(link)), track),
  ];
}

function rcTab(extra: PrExtra): HTMLElement[] {
  const out: HTMLElement[] = [];
  const report = extra.rc?.modules.length
    ? h(
        "table",
        { class: "gj-table" },
        h("thead", {}, h("tr", {}, h("th", {}, S.side.module), h("th", {}, S.side.build), h("th", {}, S.side.version), h("th", {}, S.side.steps), h("th", {}, S.side.warnings))),
        h(
          "tbody",
          {},
          ...extra.rc.modules.flatMap((m) =>
            m.builds.map((b) =>
              h(
                "tr",
                {},
                h("td", {}, m.name),
                h("td", {}, b.date),
                h("td", b.failed ? { class: "gj-crit" } : {}, b.failed ? S.side.failedBuild : (b.version ?? "")),
                h("td", {}, m.steps.map((s) => ({ ok: "✓", fail: "✗", none: "–" })[b.steps[s] ?? "none"]).join(" ")),
                h("td", {}, String(extra.rc?.warnings.length ?? 0)),
              ),
            ),
          ),
        ),
      )
    : h("span", { class: "gj-faint" }, S.side.noReport);
  out.push(fold(S.side.buildReport, report));
  out.push(
    fold(
      S.side.botComments,
      ...(extra.bot.length ? extra.bot.flatMap((b) => b.lines.map((l) => h("div", { class: "gj-line" }, h("span", {}, l)))) : [h("span", { class: "gj-faint" }, S.side.none)]),
    ),
  );
  out.push(
    fold(
      S.side.threads,
      ...(extra.threads.items.length
        ? extra.threads.items.map((t) => h("div", { class: "gj-line" }, h("b", { class: "gj-mono" }, `${t.path}${t.line ? `:${t.line}` : ""}`), h("span", { class: "gj-muted" }, `${t.author}: ${t.body}`)))
        : [h("span", { class: "gj-faint" }, S.side.none)]),
      ...(extra.threads.more ? [h("span", { class: "gj-faint" }, S.side.moreThreads(extra.threads.more))] : []),
    ),
  );
  return out;
}

export const prSideRenderer: SideRenderer = {
  type: "pr",
  mount(el, arg, sctx) {
    const a = (arg ?? {}) as PrSideArg;
    let destroyed = false;
    let pr: PrItem | undefined = a.item;
    let extra: PrExtra | null = null;
    let tab: "ov" | "rc" = "ov";
    el.classList.add("gj-side");

    const paint = (): void => {
      clear(el);
      if (!pr) return;
      sctx.setTitle(`${pr.repo}#${pr.number}`);
      el.append(
        h(
          "div",
          { class: "gj-sec" },
          h("div", { class: "gj-chips" }, prChip(pr), reviewChip(pr), pr.conflicts && chip(S.side.conflicts, "crit"), pr.autoMerge && chip(S.side.autoMerge)),
          h("b", {}, pr.title),
          h("span", { class: "gj-muted" }, `${pr.repo}#${pr.number} · ${pr.author}`),
        ),
      );
      if (extra) {
        const tabs = h("div", { class: "gj-tabs", role: "tablist" });
        for (const [id, label] of [["ov", S.side.overview], ["rc", S.side.rc]] as const) {
          const t = btn(label, { role: "tab", "data-tab": id, "aria-selected": String(tab === id) }, () => {
            tab = id;
            paint();
          });
          tabs.append(t);
        }
        el.append(tabs);
      }
      el.append(...(tab === "rc" && extra ? rcTab(extra) : overview(pr, sctx)));
    };

    const loadExtra = (item: PrItem): void => {
      void sctx
        .act("github-prs", "rc", { repo: item.repo, number: item.number })
        .then((r) => {
          if (destroyed || !r) return;
          extra = r as PrExtra;
          paint();
        })
        .catch(() => {});
    };

    if (pr) {
      paint();
      loadExtra(pr);
    } else if (a.repo && a.number) {
      const basic = (note: string): void => {
        clear(el);
        const b = a.basic;
        if (!b) {
          if (note) el.append(h("span", { class: "gj-faint" }, note));
          return;
        }
        sctx.setTitle(`${a.repo}#${a.number}`);
        el.append(
          h("div", { class: "gj-sec" }, h("div", { class: "gj-chips" }, chip(b.state, b.state === "merged" ? "ok" : b.state === "open" ? "info" : ""), b.draft && chip(S.side.draft)), h("b", {}, b.title), h("span", { class: "gj-muted" }, `${a.repo}#${a.number}`)),
          kv([[S.side.branch, b.branch], [S.side.checks2, b.checks]]),
          h("div", { class: "gj-actions" }, btn(S.side.openInBrowser, { "data-open": "" }, () => openUrl(b.url)), btn(S.side.copyLink, { "data-copy": "" }, () => copyText(b.url))),
          note && h("span", { class: "gj-faint" }, note),
        );
      };
      basic(S.side.loading);
      void sctx
        .act("github-prs", "pr", { repo: a.repo, number: a.number })
        .then((r) => {
          if (destroyed) return;
          pr = r as PrItem;
          paint();
          loadExtra(pr);
        })
        .catch((e) => {
          if (destroyed) return;
          basic(errText(e, S.side.failed));
        });
    }
    return {
      destroy() {
        destroyed = true;
        clear(el);
      },
    };
  },
};

export const issueSideRenderer: SideRenderer = {
  type: "issue",
  mount(el, arg, sctx) {
    const i = (arg as IssueSideArg).item;
    el.classList.add("gj-side");
    sctx.setTitle(`${i.repo}#${i.number}`);
    el.append(
      h("div", { class: "gj-sec" }, h("div", { class: "gj-chips" }, chip(i.state, i.state.toLowerCase() === "open" ? "ok" : "")), h("b", {}, i.title), h("span", { class: "gj-muted" }, `${i.repo}#${i.number} · ${i.author}`)),
      fold(
        S.side.details,
        kv([
          [S.side.assignees, i.assignees.join(", ") || "—"],
          [S.side.labels, i.labels.length ? h("span", { class: "gj-labels" }, ...i.labels.map((l) => chip(l))) : "—"],
          [S.side.milestone, i.milestone || "—"],
          [S.side.comments, String(i.comments)],
          [S.side.updated, ago(i.updatedAt)],
        ]),
      ),
      h("div", { class: "gj-actions" }, btn(S.side.openInBrowser, { "data-open": "" }, () => openUrl(i.url)), btn(S.side.copyLink, { "data-copy": "" }, () => copyText(i.url))),
    );
    return {
      destroy() {
        clear(el);
      },
    };
  },
};
