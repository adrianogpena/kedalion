import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../../../ui/src/core/services";
import { call as realCall } from "../api";
import { agentsAccountsStrings as S, agentsSidebarStrings as SB, agentsUsageStrings as US } from "@kedalion/strings";
import { icon } from "../panes/dom";
import { meterEl, usageThresholds } from "../usage/card";

export interface StatuslineWizardDeps {
  call: typeof realCall;
  ask: Pick<Ask, "confirm">;
  notify: Pick<Notify, "notice" | "errorBar">;
}

const ERROR_KEY = "agents.accounts";

function sample(): HTMLElement {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const card = el("details", "nc-scard");
  card.open = true;
  card.inert = true;
  card.setAttribute("aria-label", S.wizardSample);
  const summary = el("summary");
  summary.append(icon("chevron-right"));
  const badge = el("span", "nc-badge ag-umodel", "Opus 4.7 · high");
  badge.setAttribute("data-variant", "quiet");
  summary.append(el("span", "", SB.usageCard), badge);
  const body = el("div", "nc-scard-body ag-usage-body");
  const panel = el("section", "ag-ucard");
  const T = usageThresholds();
  panel.append(
    meterEl({ label: US.contextLabel, percent: 12, tone: "ok", warn: T.context[0], crit: T.context[1], text: "12% of 1M" }),
    meterEl({ label: US.fiveHour, percent: 42, tone: "ok", warn: T.fiveHour[0], crit: T.fiveHour[1], note: US.resets.replace("{time}", S.wizardResets) }),
    meterEl({ label: US.weekly, percent: 68, tone: "ok", warn: T.sevenDay[0], crit: T.sevenDay[1], note: US.resets.replace("{time}", S.wizardResetsWeek) }),
  );
  body.append(panel);
  card.append(summary, body);
  return card;
}

/**
 * First-run offer to install the statusline. Yes installs it for every account that allows it, No only records the answer;
 * both stop the offer. Closing the dialog records nothing, so it comes back at the next start. Installing from Settings answers Yes on the server.
 */
export async function offerStatusline(deps: Partial<StatuslineWizardDeps> = {}): Promise<void> {
  const d: StatuslineWizardDeps = { call: deps.call ?? realCall, ask: deps.ask ?? realAsk, notify: deps.notify ?? realNotify };
  try {
    if (!(await d.call("statusline.prompt", {})).show) return;
    const r = await d.ask.confirm({ title: S.wizardTitle, message: S.wizardMessage, ok: S.wizardYes, alt: S.wizardNo, noCancel: true, extra: sample() });
    if (!r.ok) return;
    if (r.choice === "alt") {
      await d.call("statusline.decline", {});
      return;
    }
    const { accounts } = await d.call("accounts.list", {});
    let installed = 0;
    for (const a of accounts) if ((await d.call("statusline.install", { account: a.id })).ok) installed++;
    if (installed > 0) d.notify.notice(S.wizardInstalledNotice);
    else d.notify.errorBar(ERROR_KEY, S.statuslineWriteFailed.replace("{label}", S.title));
  } catch {
    /* the offer is not essential; it comes back at the next start */
  }
}
