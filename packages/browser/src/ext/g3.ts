// g3: EventStore with spill, HAR. Spec: browser.md L255-266 (§ EventStore, HAR at L263); lifecycle.md L99 (spill deleted at start).
// The spill hook lives in packages/cdp/src/logs.ts (`BodySpill`, `NetworkLog.residentBodies/spill`).
export { createEventStore, TAB_BUDGET_BYTES, type EventStore } from "../events/store";
export { buildHar, harTimings, writeHar } from "../events/har";
