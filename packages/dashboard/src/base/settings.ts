// Integration settings `dashboard.*` (dashboard.md L55-80). Nested groups carry `.prefault({})`.
import { type GroupShape, setting, settingsGroup } from "@kedalion/contract";
import { z } from "zod";
import type { DashboardSettings } from "../types";
import { isHttpUrl } from "./columns";
import { validRegex } from "./config";

export const DASHBOARD_SETTINGS_DEFAULTS: DashboardSettings = {
  github: { botLogin: "", rcMarker: "", keepApprovalsRepos: [], policyCheckPattern: "policy-bot" },
  tickets: {
    columns: ["Open", "In Progress", "In Review", "In Test", "Ready to Merge", "Done"],
    autoMoveColumns: { openPr: "In Review", readyToMerge: "", merged: "Done" },
    jiraStatusMap: {},
    referencePattern: "",
    referenceLabel: "PCR",
  },
  endpoints: {
    weatherGeocode: "https://geocoding-api.open-meteo.com/v1",
    weatherForecast: "https://api.open-meteo.com/v1",
    fxDaily: "https://api.frankfurter.app",
    fxLive: "https://api.twelvedata.com",
  },
  spellcheck: { server: "" },
};

const URL_MESSAGE = "Enter a valid http(s) address.";
const urlSchema = () => z.string().refine(isHttpUrl, URL_MESSAGE);
const optionalUrlSchema = () => z.string().refine((v) => v === "" || isHttpUrl(v), URL_MESSAGE);

export const columnsSchema = () =>
  z
    .array(z.string().min(1, "Enter 1 to 40 characters.").max(40, "Enter 1 to 40 characters."))
    .min(2, "Enter 2 to 12 columns.")
    .max(12, "Enter 2 to 12 columns.")
    .refine((l) => new Set(l.map((c) => c.toLowerCase())).size === l.length, "Column names must be unique.");

export function dashboardSettings(): GroupShape {
  const d = DASHBOARD_SETTINGS_DEFAULTS;
  return {
    dashboard: settingsGroup("dashboard", {
      github: settingsGroup("github", {
        botLogin: setting(z.string(), { label: "Bot login for the RC tab (empty = tab hidden)", default: d.github.botLogin }),
        rcMarker: setting(z.string(), { label: "Hidden marker of the build-report comment", default: d.github.rcMarker }),
        keepApprovalsRepos: setting(z.array(z.string()), {
          label: "Repositories (owner/name) that keep approvals across pushes",
          default: d.github.keepApprovalsRepos,
        }),
        policyCheckPattern: setting(z.string().refine(validRegex, "Not a valid regular expression"), { label: "Approval-policy check pattern (regex)", default: d.github.policyCheckPattern }),
      }).prefault({}),
      tickets: settingsGroup("tickets", {
        columns: setting(columnsSchema(), { label: "Board columns", default: d.tickets.columns }),
        autoMoveColumns: settingsGroup("autoMoveColumns", {
          openPr: setting(z.string(), { label: "Column for an open PR (empty = off)", default: d.tickets.autoMoveColumns.openPr }),
          readyToMerge: setting(z.string(), { label: "Column when ready to merge (empty = off)", default: d.tickets.autoMoveColumns.readyToMerge }),
          merged: setting(z.string(), { label: "Column when merged (empty = off)", default: d.tickets.autoMoveColumns.merged }),
        }).prefault({}),
        jiraStatusMap: setting(z.record(z.string(), z.string()), { label: "Jira status to board column", default: d.tickets.jiraStatusMap }),
        referencePattern: setting(z.string().refine(validRegex, "Not a valid regular expression"), { label: "Reference pattern (regex, one capture group)", default: d.tickets.referencePattern }),
        referenceLabel: setting(z.string(), { label: "Reference label", default: d.tickets.referenceLabel }),
      }).prefault({}),
      endpoints: settingsGroup("endpoints", {
        weatherGeocode: setting(urlSchema(), { label: "Weather geocoding service URL", default: d.endpoints.weatherGeocode }),
        weatherForecast: setting(urlSchema(), { label: "Weather forecast service URL", default: d.endpoints.weatherForecast }),
        fxDaily: setting(urlSchema(), { label: "Daily exchange-rate service URL", default: d.endpoints.fxDaily }),
        fxLive: setting(urlSchema(), { label: "Live exchange-rate service URL", default: d.endpoints.fxLive }),
      }).prefault({}),
      spellcheck: settingsGroup("spellcheck", {
        server: setting(optionalUrlSchema(), { label: "Spellcheck server URL (empty = off)", default: d.spellcheck.server }),
      }).prefault({}),
    }),
  };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, d: string): string => (typeof v === "string" ? v : d);
const rx = (v: unknown, d: string): string => (typeof v === "string" && validRegex(v) ? v : d);
const url = (v: unknown, d: string): string => (typeof v === "string" && isHttpUrl(v) ? v.trim().replace(/\/+$/, "") : d);

/** `config.dashboard.*` with defaults applied; never throws. */
export function readDashboardSettings(config: Record<string, unknown>): DashboardSettings {
  const d = DASHBOARD_SETTINGS_DEFAULTS;
  const root = obj(config?.dashboard);
  const gh = obj(root.github);
  const tk = obj(root.tickets);
  const am = obj(tk.autoMoveColumns);
  const ep = obj(root.endpoints);
  const sp = obj(root.spellcheck);

  const repos = Array.isArray(gh.keepApprovalsRepos) ? gh.keepApprovalsRepos.filter((r): r is string => typeof r === "string") : d.github.keepApprovalsRepos;
  const columns = columnsSchema().safeParse(tk.columns);
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(tk.jiraStatusMap))) if (typeof v === "string") map[k] = v;
  const server = typeof sp.server === "string" && sp.server.trim() === "" ? "" : url(sp.server, d.spellcheck.server);

  return {
    github: {
      botLogin: str(gh.botLogin, d.github.botLogin),
      rcMarker: str(gh.rcMarker, d.github.rcMarker),
      keepApprovalsRepos: [...repos],
      policyCheckPattern: rx(gh.policyCheckPattern, d.github.policyCheckPattern),
    },
    tickets: {
      columns: columns.success ? columns.data : [...d.tickets.columns],
      autoMoveColumns: {
        openPr: str(am.openPr, d.tickets.autoMoveColumns.openPr),
        readyToMerge: str(am.readyToMerge, d.tickets.autoMoveColumns.readyToMerge),
        merged: str(am.merged, d.tickets.autoMoveColumns.merged),
      },
      jiraStatusMap: map,
      referencePattern: rx(tk.referencePattern, d.tickets.referencePattern),
      referenceLabel: str(tk.referenceLabel, d.tickets.referenceLabel),
    },
    endpoints: {
      weatherGeocode: url(ep.weatherGeocode, d.endpoints.weatherGeocode),
      weatherForecast: url(ep.weatherForecast, d.endpoints.weatherForecast),
      fxDaily: url(ep.fxDaily, d.endpoints.fxDaily),
      fxLive: url(ep.fxLive, d.endpoints.fxLive),
    },
    spellcheck: { server },
  };
}
