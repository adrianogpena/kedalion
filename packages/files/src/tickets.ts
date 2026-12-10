import { randomBytes } from "node:crypto";

export const DOWNLOAD_TTL_MS = 60_000;
export const VIEW_TTL_MS = 60 * 60_000;
export const MAX_VIEWS = 50;

export interface DownloadTicket {
  file: string;
  name: string;
}

export interface ViewTicket {
  root: string;
  /** Folder segments of the opened file; relative assets resolve from here. */
  dir: string[];
}

export interface Tickets {
  issueDownload(t: DownloadTicket): string;
  /** One redemption; undefined when unknown, used or expired. */
  redeemDownload(ticket: string): DownloadTicket | undefined;
  issueView(t: ViewTicket): string;
  view(id: string): ViewTicket | undefined;
  /** Live view tickets (tests). */
  liveViews(): number;
}

export function createTickets(now: () => number = Date.now): Tickets {
  const downloads = new Map<string, DownloadTicket & { expires: number }>();
  const views = new Map<string, ViewTicket & { expires: number }>();
  const sweep = () => {
    const t = now();
    for (const [k, v] of downloads) if (v.expires < t) downloads.delete(k);
    for (const [k, v] of views) if (v.expires < t) views.delete(k);
  };
  return {
    issueDownload(t) {
      sweep();
      const ticket = randomBytes(24).toString("hex");
      downloads.set(ticket, { ...t, expires: now() + DOWNLOAD_TTL_MS });
      return ticket;
    },
    redeemDownload(ticket) {
      const found = downloads.get(ticket);
      downloads.delete(ticket);
      if (!found || found.expires < now()) return undefined;
      return { file: found.file, name: found.name };
    },
    issueView(t) {
      sweep();
      while (views.size >= MAX_VIEWS) views.delete(views.keys().next().value!);
      const id = randomBytes(16).toString("hex");
      views.set(id, { ...t, expires: now() + VIEW_TTL_MS });
      return id;
    },
    view(id) {
      const found = views.get(id);
      if (!found) return undefined;
      if (found.expires < now()) {
        views.delete(id);
        return undefined;
      }
      return found;
    },
    liveViews: () => views.size,
  };
}
