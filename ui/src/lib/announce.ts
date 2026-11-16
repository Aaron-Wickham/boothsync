import { useEffect, useRef, useState } from "react";
import type { Job, Project } from "../api/types";
import { KIND_LABEL } from "./jobs";
import { statusLabel } from "./status";

function cameraLabel(project: Project | null, job: Job): string | null {
  if (!project || !job.target) return null;
  for (const cam of project.cameras) {
    if (cam.id === job.target || cam.recordings.some((r) => r.id === job.target)) return cam.label;
  }
  return null;
}

/**
 * Text for the polite live region: job completions and failures only, never progress ticks.
 * A finished sync waits for the refetched project so the message can name the result
 * ("Sync done for Cam 2: Needs review.").
 */
export function useAnnouncements(jobs: Job[], project: Project | null): string {
  const [message, setMessage] = useState("");
  const seen = useRef(new Map<string, Job["status"]>());
  const projectRef = useRef(project);
  projectRef.current = project;
  /** rec id -> the project object current when its sync finished */
  const waiting = useRef(new Map<string, { job: Job; at: Project | null }>());

  useEffect(() => {
    const prev = seen.current;
    for (const j of jobs) {
      const before = prev.get(j.id);
      if (before === undefined || before === j.status) continue;
      const cam = cameraLabel(projectRef.current, j);
      const what = cam ? ` for ${cam}` : "";
      if (j.status === "failed") setMessage(`${KIND_LABEL[j.kind]} failed${what}.`);
      else if (j.status === "done" && j.kind === "sync" && j.target)
        waiting.current.set(j.target, { job: j, at: projectRef.current });
      else if (j.status === "done") setMessage(`${KIND_LABEL[j.kind]} done${what}.`);
    }
    seen.current = new Map(jobs.map((j) => [j.id, j.status]));
  }, [jobs]);

  useEffect(() => {
    if (!project) return;
    for (const [rec, { job, at }] of waiting.current) {
      const status = project.sync[rec]?.status;
      if (project === at || !status) continue;
      waiting.current.delete(rec);
      const cam = cameraLabel(project, job);
      setMessage(`Sync done${cam ? ` for ${cam}` : ""}: ${statusLabel(status)}.`);
    }
  }, [project]);

  return message;
}
