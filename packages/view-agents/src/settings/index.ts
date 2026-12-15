import { registerSettingsPage } from "../../../ui/src/core/registry";
import { setting } from "../../../ui/src/core/config";
import { registerRowExtras } from "../../../ui/src/settings/row-extras";
import { agentsSettingsStrings as S } from "@kedalion/strings";
import { mountBudgets } from "./budgets";
import { AGENTS_KEYS, AGENTS_PAGE, USAGE_KEYS, USAGE_PAGE, agentsExtras } from "./rows";
import "../css/settings.css";

export { AGENTS_PAGE, USAGE_PAGE, AGENTS_KEYS, USAGE_KEYS } from "./rows";

/** Registers the Settings pages `agents` and `agents.usage` (row extras, hook approvals, budgets editor). Returns the unregister. */
export function registerAgentsSettings(): () => void {
  const offs = [
    registerRowExtras(agentsExtras()),
    registerSettingsPage({ id: AGENTS_PAGE, title: S.agentsTitle, keys: [...AGENTS_KEYS] }),
    registerSettingsPage({
      id: USAGE_PAGE,
      title: S.usageTitle,
      parent: AGENTS_PAGE,
      keys: [...USAGE_KEYS],
      mount: (el) => mountBudgets(el, { currency: () => setting<string | undefined>("usage.currency") ?? "USD" }),
    }),
  ];
  return () => {
    for (const o of offs) o();
  };
}
