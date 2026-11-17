import { useLocation } from "react-router-dom";
import type { Job, Project } from "../api/types";
import { projectSteps } from "../lib/steps";
import { StepTrail } from "../ui/StepTrail";

/** The six-step bar; it doubles as a status bar: Sync carries the live attention count. */
export default function StepNav({ projectId, project, jobs }: { projectId: string; project: Project; jobs: Job[] }) {
  const { pathname, search } = useLocation();
  return <StepTrail steps={projectSteps(projectId, project, jobs, pathname, search)} />;
}
