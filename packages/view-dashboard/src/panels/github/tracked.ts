import { dashboardGithubStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { chip, dot, errText, h, hint, meta, mrow, openUrl, rows } from "./dom";
import type { TrackedPr } from "./model";
import { dataPanel } from "./panel";

const MAX_TRACKED = 50;

const CHECK: Record<TrackedPr["checks"]["state"], [string, string]> = {
  passed: ["ok", S.passed],
  failed: ["crit", S.failed],
  pending: ["info", S.running],
  none: ["", S.noChecks],
};

export const trackedRenderer: PanelRenderer = dataPanel("github-tracked", (body, data: { items?: TrackedPr[] }, ctx) => {
  const items = data.items ?? [];
  const input = h("input", { type: "text", class: "nc-input", placeholder: S.trackPlaceholder, "data-track-input": "" });
  const err = h("span", { class: "gj-err", role: "alert" });
  const submit = async (): Promise<void> => {
    const ref = input.value.trim();
    if (!ref) return;
    try {
      await ctx.act("track", { ref });
      input.value = "";
      err.textContent = "";
      await ctx.refresh();
    } catch (e) {
      err.textContent = errText(e, S.trackFailed);
    }
  };
  const add = h("button", { type: "button", class: "nc-btn", "data-size": "sm", "data-track": "" }, S.trackAdd);
  add.addEventListener("click", () => void submit());
  input.addEventListener("keydown", (ev) => {
    if ((ev as KeyboardEvent).key === "Enter") void submit();
  });
  body.append(h("div", { class: "gj-track" }, input, add, h("span", { class: "gj-faint" }, S.trackedCount(items.length, MAX_TRACKED))), err);

  if (!items.length) {
    body.append(hint(S.emptyTracked, S.emptyTrackedHint));
    return 0;
  }
  body.append(
    rows(
      ...items.map((t) => {
        const [tone, label] = CHECK[t.checks.state] ?? CHECK.none;
        const untrack = h("button", { type: "button", class: "nc-btn", "data-size": "sm", "data-variant": "quiet", "data-untrack": `${t.owner}/${t.repo}#${t.number}` }, S.untrack);
        untrack.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void ctx
            .act("untrack", { owner: t.owner, repo: t.repo, number: t.number })
            .then(() => ctx.refresh())
            .catch(() => {});
        });
        const li = mrow({
          name: t.title,
          lead: dot(t.state === "merged" ? "ok" : t.state === "closed" ? "" : "info"),
          attrs: { "data-tracked": `${t.owner}/${t.repo}#${t.number}` },
          meta: meta(`${t.owner}/${t.repo}#${t.number}`, h("span", { class: "gj-mono" }, t.branch)),
          trail: [
            t.changesRequested && chip(S.changesRequested, "crit"),
            t.ready && chip(S.ready, "ok"),
            t.rc && chip(S.rc, "info"),
            t.draft ? chip(S.draft) : chip(label, tone),
          ],
          onClick: () => openUrl(t.url),
        });
        li.classList.add("gj-li-act");
        li.append(untrack);
        return li;
      }),
    ),
  );
  return items.length;
});
