/** The Agents view package (P4b-2). */
import { registerView } from "../../ui/src/core/registry";
import { registerAccountsSettings } from "./accounts";
import { mountAgents } from "./host/view";
import { registerAgentsSettings } from "./settings";
import { agentsHostStrings as hostStrings } from "@kedalion/strings";

export { mountAgents, type AgentsHostDeps } from "./host/view";
export { registerAgentsSettings } from "./settings";
export { registerAccountsSettings } from "./accounts";

/** Registers the Settings pages and the view `agents` (icon `agents-pawns`). Returns the unregister. */
export function registerAgentsView(): () => void {
  const offs = [
    registerAgentsSettings(),
    registerAccountsSettings(),
    registerView({ id: "agents", title: hostStrings.viewTitle, icon: "agents-pawns", mount: (el) => mountAgents(el) }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
