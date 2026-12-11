import { notifyField } from "../base/config";
import { dashboardInvalid } from "../base/errors";
import type { TrackedPr } from "../ext/g8";
import type { DashboardSource, PanelField, PanelKind } from "../types";
import { parseTrackedPrRef, type PrRef } from "./refs";
import { addRef, fetchPrs, readRefs, removeRef } from "./tracked";

const TRACKED_TTL_MS = 5 * 60_000;

export const TRACKED_FIELDS: readonly PanelField[] = [
  { key: "readyLabel", type: "labels", default: [], options: "github-labels" },
  { key: "rcLabel", type: "labels", default: [], options: "github-labels" },
  notifyField(false),
];

interface TrackedConfig {
  readyLabel?: string | string[];
  rcLabel?: string | string[];
  [key: string]: unknown;
}

function heading(pr: TrackedPr, isNew: boolean): string {
  if (isNew) return "New PR added";
  if (pr.state === "merged") return "Merged";
  if (pr.state === "closed") return "Closed";
  switch (pr.checks.state) {
    case "passed":
      return "Passed";
    case "failed":
      return "Failed";
    case "pending":
      return "Running";
    default:
      return "No checks";
  }
}

export function githubTrackedSources(): DashboardSource[] {
  const source: DashboardSource<TrackedConfig, { items: TrackedPr[] }> = {
    id: "github-tracked",
    fields: TRACKED_FIELDS,
    connections: ["github"],
    notifies: true,
    ttl: TRACKED_TTL_MS,
    async fetch(config, ctx) {
      const refs = readRefs(ctx);
      if (!refs.length) return { items: [] };
      const conn = await ctx.connection("github");
      const items = await fetchPrs(ctx, conn, refs, config);
      ctx.changes(items, {
        key: (p) => `${p.owner}/${p.repo}#${p.number}`,
        sig: (p) => [p.state, p.reviewDecision ?? "", p.changesRequested, p.checks.state, `${p.checks.passed}/${p.checks.total}`].join("|"),
        title: "Tracked pull requests",
        line: (p) => p.title,
        heading,
        url: (p) => p.url,
        panel: "github-tracked",
      });
      return { items };
    },
    actions: {
      track(payload, _config, ctx) {
        const input = (payload as { ref?: unknown } | null)?.ref;
        const ref = typeof input === "string" ? parseTrackedPrRef(input) : null;
        if (!ref) throw dashboardInvalid("Paste a GitHub pull request link or owner/repo#123.");
        addRef(ctx, ref);
        return null;
      },
      untrack(payload, _config, ctx) {
        const p = (payload ?? {}) as Partial<PrRef>;
        if (typeof p.owner === "string" && typeof p.repo === "string" && typeof p.number === "number") removeRef(ctx, { owner: p.owner, repo: p.repo, number: p.number });
        return null;
      },
    },
  };
  return [source];
}

export function githubTrackedKinds(): PanelKind[] {
  return [
    {
      id: "github-tracked",
      category: "github",
      size: { w: 8, h: 12, minW: 2, minH: 5 },
      fields: TRACKED_FIELDS,
      source: "github-tracked",
      allowMultiple: false,
    },
  ];
}
