// g4: connections, layouts and presets. Spec: dashboard.md L30-38, L40-53, L255 (moves), L261-264, L272.
export { createConnectionStore, type ConnectionStoreDeps, authHeader, ghHostname, tokenRef, GITHUB_API, TODOIST_API, MAX_CONNECTIONS } from "../connections/store";
export {
  connectionRoutes,
  connectionsListRoute,
  connectionsSaveRoute,
  connectionsDeleteRoute,
  connectionsTestRoute,
} from "../connections/routes";
export { createLayoutStore, type LayoutStoreDeps, SECRET_REFS_KEY } from "../layouts/store";
export { layoutRoutes, layoutsGetRoute, layoutsSaveRoute, layoutsSecretRoute, presetsGetRoute, presetsSaveRoute } from "../layouts/routes";
export { validateState, checkPreset, panelRef, presetRef, DEFAULT_LAYOUT_NAME, MAX_LAYOUTS, MAX_ITEMS, MAX_PRESETS } from "../layouts/validate";
