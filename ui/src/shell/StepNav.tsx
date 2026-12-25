import { useLocation } from "react-router-dom";
import type { Job, Project } from "../api/types";
import { projectSteps } from "../lib/steps";
import { stepOfPath } from "../lib/timelineStep";
import { useEngineSteps, useTimelineStatus } from "../lib/timelineStatus";
import { StepTrail } from "../ui/StepTrail";

/** The seven-step bar; it doubles as a status bar: Sync carries the live attention count, Drops / Cuts / Motion / Export / Clips what the Timeline reports, or the engine before it has. */
export default function StepNav({ projectId, project, jobs }: { projectId: string; project: Project; jobs: Job[] }) {
  const { pathname } = useLocation();
  useEngineSteps(projectId, project, stepOfPath(pathname) !== null);
  const { dropsProgress, hasEdit, exportDone, clipsDone } = useTimelineStatus();
  return <StepTrail steps={projectSteps(projectId, project, jobs, pathname, { dropsProgress, hasEdit, exportDone, clipsDone })} />;
}
