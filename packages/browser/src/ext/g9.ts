// g9: acting tools and their locator/actionability support. Spec: browser.md L34-63 (§ Tool mechanics: locators, actionability, effect report),
// L102-114 (§ Acting tools). Implemented in ../tools/act/ (locate, effect, input, tools); this file is the exported surface.
export { diffTexts, withEffect } from "../tools/act/effect";
export { KEY_NAMES, parseKey } from "../tools/act/input";
export { actionableFor, ElementGone, locate, waitActionable } from "../tools/act/locate";
export type { Located, LocateKind, LocateOpts, TargetLookup } from "../tools/act/locate";
export { createActTools, setTargetStore } from "../tools/act/tools";
