/** The Agents view package (P4b-2). */
import { declareCommands, registerView } from "../../ui/src/core/registry";
import { registerActionCommands } from "./actions/commands";
import { registerSidebarCommands } from "./sidebar/commands";
import { registerAccountsSettings } from "./accounts";
import type { AgentsCtx } from "./ctx";
import { mountAgents } from "./host/view";
import { registerAgentsSettings } from "./settings";
import { agentsHostStrings as hostStrings } from "@kedalion/strings";

export { mountAgents, type AgentsHostDeps } from "./host/view";
export { registerAgentsSettings } from "./settings";
export { registerAccountsSettings } from "./accounts";

/** Stands in for the view context while only the command definitions are read. */
const INERT: AgentsCtx = new Proxy(function () {}, { get: () => INERT, apply: () => INERT }) as unknown as AgentsCtx;

export { offerStatusline } from "./accounts/wizard";

/** Registers the Settings pages and the view `agents` (icon `agents-pawns`). Returns the unregister. */
export function registerAgentsView(): () => void {
  const offs = [
    declareCommands(() => {
      registerSidebarCommands(INERT);
      registerActionCommands(INERT);
    }),
    registerAgentsSettings(),
    registerAccountsSettings(),
    registerView({ id: "agents", title: hostStrings.viewTitle, icon: "agents-pawns", mount: (el) => mountAgents(el) }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
