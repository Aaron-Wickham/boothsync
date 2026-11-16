import { useEffect, useRef, useState } from "react";
import type { Job, Project } from "../api/types";
import type { JobStats } from "./jobs";

const SCREENS: Record<string, string> = { import: "Import", sync: "Sync review", timeline: "Timeline" };

export function screenName(pathname: string): string {
  if (pathname === "/") return "Projects";
  return SCREENS[pathname.split("/")[3] ?? ""] ?? "SetCut";
}

/**
 * "{pct}% · {project} · SetCut" while jobs run, "Ready to review · ..." once the last sync finishes
 * (until the user opens Sync review or new jobs start), else "{screen} · {project} · SetCut".
 */
export function useDocumentTitle(pathname: string, project: Project | null, jobs: Job[], stats: JobStats) {
  const [ready, setReady] = useState(false);
  const wasActive = useRef(false);
  const onSync = screenName(pathname) === "Sync review";

  useEffect(() => {
    if (stats.active > 0) setReady(false);
    else if (wasActive.current && stats.failed === 0 && jobs.some((j) => j.kind === "sync" && j.status === "done")) setReady(true);
    wasActive.current = stats.active > 0;
  }, [stats.active, stats.failed, jobs]);

  useEffect(() => {
    if (onSync) setReady(false);
  }, [onSync, pathname]);

  useEffect(() => {
    const tail = [project?.name, "SetCut"].filter(Boolean).join(" · ");
    const head = stats.active > 0 ? `${stats.pct}%` : ready && !onSync ? "Ready to review" : screenName(pathname);
    document.title = `${head} · ${tail}`;
  }, [pathname, project, stats.active, stats.pct, ready, onSync]);
}
