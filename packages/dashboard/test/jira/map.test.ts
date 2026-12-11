import { describe, expect, test } from "bun:test";
import { formatAge, formatDuration, isOverdue } from "../../src/ext/g9";
import { infoFields, mapInfo } from "../../src/jira/info";
import { breakdown, daysLeft, mapJiraIssue, mapSprint, pickFieldIds, refreshMs, requestFields, sprintName, statusTone } from "../../src/jira/map";

const raw = (key: string, status: string, category: string, extra: Record<string, unknown> = {}) => ({
  key,
  fields: { summary: `s ${key}`, status: { name: status, statusCategory: { key: category } }, ...extra },
});

describe("mapping", () => {
  test("status tone by category", () => {
    expect(statusTone("new")).toBe("neutral");
    expect(statusTone("indeterminate")).toBe("info");
    expect(statusTone("done")).toBe("ok");
  });

  test("requestFields adds only the chosen columns", () => {
    expect(requestFields([])).toEqual(["summary", "status"]);
    expect(requestFields(["priority", "due", "sprint"], { sprint: "customfield_1" })).toEqual(["summary", "status", "priority", "duedate", "customfield_1"]);
  });

  test("mapJiraIssue", () => {
    const i = mapJiraIssue(
      raw("A-1", "In Progress", "indeterminate", { assignee: { displayName: "Ann" }, priority: { name: "High" }, customfield_2: 3, customfield_1: [{ name: "S1", state: "closed" }, { name: "S2", state: "active" }] }),
      "https://x.atlassian.net/",
      { points: "customfield_2", sprint: "customfield_1" },
    );
    expect(i).toMatchObject({ key: "A-1", status: "In Progress", tone: "info", assignee: "Ann", priority: "High", points: 3, sprint: "S2", url: "https://x.atlassian.net/browse/A-1" });
  });

  test("sprintName handles the legacy string form", () => {
    expect(sprintName(["com.atlassian...Sprint@1[id=1,state=ACTIVE,name=Sprint 7,goal=]"])).toBe("Sprint 7");
    expect(sprintName(null)).toBe("");
  });

  test("pickFieldIds", () => {
    expect(pickFieldIds([{ id: "customfield_9", name: "Story point estimate" }, { id: "customfield_5", name: "Sprint" }])).toEqual({ points: "customfield_9", sprint: "customfield_5" });
  });

  test("refreshMs is never below 60 s", () => {
    expect(refreshMs(1)).toBe(60_000);
    expect(refreshMs(30)).toBe(1_800_000);
    expect(refreshMs(0)).toBe(300_000);
  });

  test("breakdown sorts by count then label", () => {
    const list = [raw("A-1", "Open", "new"), raw("A-2", "Done", "done"), raw("A-3", "Open", "new")].map((r) => mapJiraIssue(r, "https://j"));
    expect(breakdown(list, "status")).toEqual([{ label: "Open", count: 2 }, { label: "Done", count: 1 }]);
    expect(breakdown(list, "assignee")).toEqual([{ label: "", count: 3 }]);
  });
});

describe("sprint", () => {
  test("lanes by category, progress and days left", () => {
    const now = Date.parse("2026-10-20T12:00:00Z");
    const list = [raw("A-1", "Open", "new"), raw("A-2", "Doing", "indeterminate"), raw("A-3", "Done", "done"), raw("A-4", "Done", "done")].map((r) => mapJiraIssue(r, "https://j"));
    const s = mapSprint({ name: "S1", goal: "ship", endDate: "2026-10-23T12:00:00Z" }, list, now);
    expect(s).toMatchObject({ name: "S1", goal: "ship", daysLeft: 3, done: 2, total: 4 });
    expect([s.todo.length, s.doing.length, s.finished.length]).toEqual([1, 1, 2]);
  });

  test("daysLeft", () => {
    expect(daysLeft("2020-01-01T00:00:00Z", Date.now())).toBe(0);
    expect(daysLeft(undefined, 0)).toBeNull();
  });
});

describe("mapInfo", () => {
  const issue = {
    key: "ABC-1",
    fields: {
      status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
      issuetype: { name: "Bug" },
      priority: { name: "High" },
      assignee: { displayName: "Ana" },
      parent: { key: "ABC-9", fields: { summary: "Epic" } },
      labels: ["a", "b"],
      fixVersions: [{ name: "1.2" }],
      issuelinks: [
        { type: { inward: "relates to", outward: "relates to" }, outwardIssue: { key: "ABC-3", fields: { summary: "Rel", status: { name: "Open" } } } },
        { type: { inward: "is blocked by", outward: "blocks" }, inwardIssue: { key: "ABC-2", fields: { summary: "Blocker", status: { name: "Open" } } } },
      ],
      customfield_1: 5,
      timeoriginalestimate: 57600,
      timeestimate: 28800,
      timespent: 0,
      updated: "2026-10-01T10:00:00.000+0000",
      duedate: "2026-10-20",
      comment: { comments: [{ author: { displayName: "Bo" }, created: "c1", body: "first" }, { author: { displayName: "Cy" }, created: "c2", body: "last" }] },
    },
  };

  test("maps the fields, blockers first", () => {
    const info = mapInfo(issue, "https://j/", "customfield_1");
    expect(info).toMatchObject({ key: "ABC-1", status: "In Progress", tone: "info", type: "Bug", priority: "High", assignee: "Ana", parent: "ABC-9 Epic", points: 5, originalEstimate: 57600, remainingEstimate: 28800, timeSpent: null, url: "https://j/browse/ABC-1" });
    expect(info.links.map((l) => [l.key, l.blocker])).toEqual([["ABC-2", true], ["ABC-3", false]]);
    expect(info.lastComment).toEqual({ author: "Cy", created: "c2", body: "last" });
  });

  test("empty issue gives empty values", () => {
    expect(mapInfo({ key: "X-1" })).toMatchObject({ status: "", assignee: "", parent: "", labels: [], links: [], points: null, lastComment: null });
  });

  test("infoFields adds the points field only when known", () => {
    expect(infoFields()).not.toContain("customfield_1");
    expect(infoFields("customfield_1")).toContain("customfield_1");
  });
});

test("formatDuration uses 8h days and 5d weeks", () => {
  expect(formatDuration(3600 * 6)).toBe("6h");
  expect(formatDuration(3600 * 12)).toBe("1d 4h");
  expect(formatDuration(3600 * 8 * 5)).toBe("1w");
});

test("formatAge", () => {
  const now = Date.parse("2026-10-26T12:00:00Z");
  expect(formatAge("2026-10-26T07:00:00Z", now)).toBe("5h");
  expect(formatAge("2026-10-14T12:00:00Z", now)).toBe("12d");
  expect(formatAge("2026-07-26T12:00:00Z", now)).toBe("3mo");
  expect(formatAge("2024-01-01T00:00:00Z", now)).toBe("2y");
  expect(formatAge("x", now)).toBe("");
});

test("isOverdue ignores done tickets and empty dates", () => {
  const now = Date.parse("2026-10-26T12:00:00");
  expect(isOverdue("2026-10-20", "info", now)).toBe(true);
  expect(isOverdue("2026-10-20", "ok", now)).toBe(false);
  expect(isOverdue("", "info", now)).toBe(false);
  expect(isOverdue("2026-10-26", "info", now)).toBe(false);
});
