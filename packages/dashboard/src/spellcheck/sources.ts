import { sourceError, sourceFetch } from "../base/errors";
import type { DashboardSource, PanelField, PanelKind } from "../types";
import { AUTO, checkUrl, isLanguageCode, MAX_TEXT, parseCheck, preferredVariants, type SpellResult } from "./model";

export const SPELLCHECK_FIELDS: readonly PanelField[] = [{ key: "languages", type: "text", default: "", maxLength: 1000 }];

export const spellcheckSource: DashboardSource<{ languages: string }> = {
  id: "spellcheck",
  fields: SPELLCHECK_FIELDS,
  settings: ["dashboard.spellcheck"],
  actions: {
    async check(payload, config, ctx): Promise<SpellResult> {
      const { text: raw, language: lang } = (payload ?? {}) as { text?: unknown; language?: unknown };
      const text = typeof raw === "string" ? raw.slice(0, MAX_TEXT) : "";
      const language = typeof lang === "string" && isLanguageCode(lang) ? lang : AUTO;
      const server = ctx.settings().spellcheck.server.trim();
      if (!server || !text.trim()) return { language, issues: [] };
      const url = checkUrl(server);
      if (!url) throw sourceError("not-configured", "Enter a valid http(s) address.");
      const body = new URLSearchParams({ text, language, level: "picky" });
      if (language === AUTO) body.set("preferredVariants", preferredVariants(String(config?.languages ?? "")));
      const res = await sourceFetch(ctx, url, { method: "POST", body, headers: { Accept: "application/json" } });
      const result = parseCheck(await res.json().catch(() => undefined), text);
      if (!result) throw sourceError("upstream", "The server answered in an unexpected format.");
      return result;
    },
  },
};

export const spellcheckKind: PanelKind = {
  id: "spellcheck",
  category: "misc",
  size: { w: 8, h: 16, minW: 2, minH: 8 },
  fields: SPELLCHECK_FIELDS,
  allowMultiple: false,
};
