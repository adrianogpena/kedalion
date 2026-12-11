// g5: source host. Spec: dashboard.md L14-28, L53, L82-93, L272. OLD: kedalion/packages/view-grid/src/server.ts. Code lives in ../host/.
export { assembleSources, cleanSourceConfig } from "../host/sources";
export { createSourceCtx } from "../host/ctx";
export { toCollectorSources } from "../host/collect";
export { sourceRoutes } from "../host/routes";
export { startWatchers, dropSources, startInvalidation } from "../host/watch";
