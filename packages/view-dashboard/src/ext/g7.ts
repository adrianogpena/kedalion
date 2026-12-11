/**
 * g7: Pods, Containers and Timesheet panels; side panels `pod`, `ctr`. Spec dashboard.md L173-214.
 */
import { ctrSideRenderer } from "../panels/ops/ctr-side";
import { containersRenderer } from "../panels/ops/containers";
import { podSideRenderer } from "../panels/ops/pod-side";
import { podsRenderer } from "../panels/ops/pods";
import { timesheetRenderer } from "../panels/timesheet/timesheet";
import { registerPanel, registerSide } from "../registry";

/** Registers pods, containers, timesheet and the `pod` and `ctr` side panels. */
export function registerOpsPanels(): () => void {
  const offs = [
    registerPanel(podsRenderer),
    registerPanel(containersRenderer),
    registerPanel(timesheetRenderer),
    registerSide(podSideRenderer),
    registerSide(ctrSideRenderer),
  ];
  return () => {
    for (const off of offs) off();
  };
}
