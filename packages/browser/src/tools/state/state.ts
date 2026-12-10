// browser_cookies, browser_cookie_set, browser_cookies_clear, browser_storage, browser_storage_set, browser_storage_clear, browser_emulate.
// Spec: browser.md L150-163.
import { resolveEmulation, DEVICE_PRESETS, type CookieInput, type Emulation } from "@kedalion/cdp";
import { tool } from "@kedalion/contract";
import type { AnyTool } from "@kedalion/core";
import type { ToolCtx } from "@kedalion/mcp/context";
import { z } from "zod";
import { browserError } from "../../ext/g1";
import type { PageToolDeps } from "../../types";
import { tabArg, tabOf, withWarning } from "../net/util";
import { clearCookies, clearStorageKind, cookieLine, deleteCookie, listCookies, removeStorageValue, setCookie, setStorageValue, storageSnapshot, storageText } from "./ops";

const PRESET_IDS = Object.keys(DEVICE_PRESETS);

export function createStateTools(_deps: PageToolDeps): AnyTool[] {
  const cookies = tool<ToolCtx, any>({
    name: "browser_cookies",
    title: "Browser cookies",
    description: "List the cookies of the tab page (scope page, default) or of the whole browser (scope all). Values are shown; clear them with browser_cookies_clear.",
    input: z.object({
      scope: z.enum(["page", "all"]).optional(),
      name: z.string().optional().describe("Only cookies whose name contains this text."),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: true },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "read");
      const needle = a.name?.toLowerCase();
      const list = (await listCookies(svc.session(rec.id), svc.client(), a.scope === "all" ? "all" : "page", rec.url)).filter((c) => !needle || c.name.toLowerCase().includes(needle));
      if (!list.length) return "No cookies.";
      return { text: list.map(cookieLine).join("\n"), hint: "Pass name to narrow the list." };
    },
  });

  const cookieSet = tool<ToolCtx, any>({
    name: "browser_cookie_set",
    title: "Browser cookie set",
    description: "Create or overwrite a cookie. Without domain it applies to the host of the tab page. expires is Unix seconds; leave it out for a session cookie. Profile-wide.",
    input: z.object({
      name: z.string(),
      value: z.string(),
      domain: z.string().optional(),
      path: z.string().optional().describe("Default /."),
      expires: z.number().optional().describe("Unix seconds."),
      httpOnly: z.boolean().optional(),
      secure: z.boolean().optional(),
      sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "act");
      const input: CookieInput = {
        name: a.name,
        value: a.value,
        ...(a.domain ? { domain: a.domain } : {}),
        ...(a.path ? { path: a.path } : {}),
        ...(typeof a.expires === "number" && Number.isFinite(a.expires) ? { expires: a.expires } : {}),
        ...(a.httpOnly ? { httpOnly: true } : {}),
        ...(a.secure ? { secure: true } : {}),
        ...(a.sameSite ? { sameSite: a.sameSite } : {}),
      };
      await setCookie(svc.session(rec.id), input, rec.url);
      return withWarning(`Cookie ${a.name} set.`, svc, ctx);
    },
  });

  const cookiesClear = tool<ToolCtx, any>({
    name: "browser_cookies_clear",
    title: "Browser cookies clear",
    description: "Delete cookies: one by name (and optional domain), all of the tab page (scope page, default) or all of the browser (scope all). Profile-wide with scope all.",
    input: z.object({
      scope: z.enum(["page", "all"]).optional(),
      name: z.string().optional().describe("Delete only the cookies with this exact name."),
      domain: z.string().optional().describe("With name: only this domain."),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "act");
      const session = svc.session(rec.id);
      const scope = a.scope === "all" ? "all" : "page";
      if (!a.name) return withWarning(`Cleared ${await clearCookies(session, svc.client(), scope, rec.url)} cookies.`, svc, ctx);
      const hit = (await listCookies(session, svc.client(), scope, rec.url)).filter((c) => c.name === a.name && (!a.domain || c.domain === a.domain));
      for (const c of hit) await deleteCookie(session, c);
      return withWarning(`Deleted ${hit.length} cookie${hit.length === 1 ? "" : "s"} named ${a.name}.`, svc, ctx);
    },
  });

  const storage = tool<ToolCtx, any>({
    name: "browser_storage",
    title: "Browser storage",
    description: "List localStorage, sessionStorage and the IndexedDB database names of the tab page origin (values are cut at 200 characters).",
    input: z.object({
      kind: z.enum(["local", "session", "indexeddb"]).optional().describe("Default: all three."),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: true },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "read");
      const snap = await storageSnapshot(svc.session(rec.id), rec.url);
      return { text: storageText(snap, a.kind), hint: "Pass kind to list one storage." };
    },
  });

  const storageSet = tool<ToolCtx, any>({
    name: "browser_storage_set",
    title: "Browser storage set",
    description: "Set one localStorage or sessionStorage item.",
    input: z.object({ kind: z.enum(["local", "session"]), key: z.string(), value: z.string(), tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "act");
      await setStorageValue(svc.session(rec.id), rec.url, a.kind, a.key, a.value);
      return withWarning(`${a.kind}Storage ${a.key} set.`, svc, ctx);
    },
  });

  const storageClear = tool<ToolCtx, any>({
    name: "browser_storage_clear",
    title: "Browser storage clear",
    description:
      "Clear web storage of the tab page origin: kind local, session or indexeddb (all of it, or one item/database with key), or kind site for all site data: cookies, storage, IndexedDB, caches and service workers (includeCache also clears the HTTP cache). Reload the page afterwards.",
    input: z.object({
      kind: z.enum(["local", "session", "indexeddb", "site"]),
      key: z.string().optional().describe("Only this item (or IndexedDB database name)."),
      includeCache: z.boolean().optional().describe("With kind site: also clear the HTTP cache."),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "act");
      const session = svc.session(rec.id);
      if (a.kind === "site") {
        await clearStorageKind(session, rec.url, "site", { includeCache: !!a.includeCache });
        return withWarning("Site data cleared.", svc, ctx);
      }
      if (a.key) {
        await removeStorageValue(session, rec.url, a.kind, a.key);
        return withWarning(`Removed ${a.key} from ${a.kind}.`, svc, ctx);
      }
      await clearStorageKind(session, rec.url, a.kind);
      return withWarning(`Cleared ${a.kind}.`, svc, ctx);
    },
  });

  const emulate = tool<ToolCtx, any>({
    name: "browser_emulate",
    title: "Browser emulate",
    description: `Make the tab act like a device: a preset (${PRESET_IDS.join(", ")}) or a custom width and height, plus user agent, locale (e.g. pt-BR) and timezone (e.g. America/Sao_Paulo). Replaces the tab's whole emulation. reset clears everything. Reload the page afterwards.`,
    input: z.object({
      preset: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      dpr: z.number().optional(),
      mobile: z.boolean().optional(),
      userAgent: z.string().optional(),
      locale: z.string().optional(),
      timezone: z.string().optional(),
      cacheDisabled: z.boolean().optional().describe("Bypass the HTTP cache."),
      network: z.enum(["offline", "slow3g", "fast3g"]).optional().describe("Throttle the network."),
      reset: z.boolean().optional(),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "act");
      if (a.reset) {
        await svc.setEmulation(rec.id, null);
        return "Emulation cleared.";
      }
      if ((a.width === undefined) !== (a.height === undefined)) throw browserError("invalid_args", "Pass width and height together.");
      const input: Emulation = {};
      if (a.preset !== undefined) input.preset = a.preset;
      if (a.width !== undefined && Number.isFinite(a.width)) input.width = a.width;
      if (a.height !== undefined && Number.isFinite(a.height)) input.height = a.height;
      if (a.dpr !== undefined && Number.isFinite(a.dpr)) input.dpr = a.dpr;
      if (a.mobile !== undefined) input.mobile = a.mobile;
      if (a.userAgent) input.userAgent = a.userAgent;
      if (a.locale) input.locale = a.locale;
      if (a.timezone) input.timezone = a.timezone;
      if (a.cacheDisabled !== undefined) input.cacheDisabled = a.cacheDisabled;
      if (a.network) input.network = a.network;
      let e: Emulation;
      try {
        e = resolveEmulation(input);
      } catch (err) {
        throw browserError("invalid_args", err instanceof Error ? err.message : String(err));
      }
      await svc.setEmulation(rec.id, e);
      return `Emulation: ${JSON.stringify(e)}`;
    },
  });

  return [cookies, cookieSet, cookiesClear, storage, storageSet, storageClear, emulate] as AnyTool[];
}
