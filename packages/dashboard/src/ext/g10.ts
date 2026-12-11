// g10: Tickets rules and store. Spec: dashboard.md L145-162, L164, L269. Code is in ../tickets/.
export {
  AUTO_MOVE_RULES,
  TICKET_LIMITS,
  type AutoMoveRule,
  type LinkPod,
  type Stage,
  type Ticket,
  type TicketBoard,
  type TicketLink,
  type TicketStore,
  type Unlinked,
} from "../tickets/types";
export { createTicketStore, boardKeys } from "../tickets/store";
export { podIdOf as podId, normPodId, workloadName } from "../tickets/pod-id";
export { linkTickets, prKey, podKey, prStage, podsStage } from "../tickets/linker";
export { applyAutoMove, moveTicket, jiraDrift, ticketFields, firedRules } from "../tickets/rules";
