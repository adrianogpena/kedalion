/**
 * g5: GitHub and Jira panel bodies and side panels `pr`, `issue`, `jira`. Spec dashboard.md L95-144.
 */
import { actionsRenderer, notificationsRenderer, overviewRenderer, releasesRenderer } from "../panels/github/repo";
import { issueSideRenderer, prSideRenderer } from "../panels/github/side";
import { issuesRenderer, prQueryRenderer, prsRenderer } from "../panels/github/prs";
import { trackedRenderer } from "../panels/github/tracked";
import { jiraCountRenderer, jiraIssuesRenderer, jiraSprintRenderer } from "../panels/jira/jira";
import { jiraSideRenderer } from "../panels/jira/side";
import { registerPanel, registerSide } from "../registry";

/** Registers renderers for github-prs, github-pr-query, github-issues, github-actions, github-notifications, github-releases, github-overview, github-tracked, jira-issues, jira-count, jira-sprint and the `pr`, `issue`, `jira` side panels. */
export function registerGithubJiraPanels(): () => void {
  const offs = [
    registerPanel(prsRenderer),
    registerPanel(prQueryRenderer),
    registerPanel(issuesRenderer),
    registerPanel(actionsRenderer),
    registerPanel(notificationsRenderer),
    registerPanel(releasesRenderer),
    registerPanel(overviewRenderer),
    registerPanel(trackedRenderer),
    registerPanel(jiraIssuesRenderer),
    registerPanel(jiraCountRenderer),
    registerPanel(jiraSprintRenderer),
    registerSide(prSideRenderer),
    registerSide(issueSideRenderer),
    registerSide(jiraSideRenderer),
  ];
  return () => {
    for (const off of offs) off();
  };
}
