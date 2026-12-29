import { useEffect, useRef, useState } from "react";
import type { Job, Project } from "../api/types";
import type { JobStats } from "./jobs";
import { STEP_NAMES } from "./timelineStep";

const SCREENS: Record<string, string> = { import: "Import", sync: "Sync", ...STEP_NAMES };

export function screenName(pathname: string): string {
  if (pathname === "/") return "Projects";
  if (pathname === "/settings") return "Settings";
  return SCREENS[pathname.split("/")[3] ?? ""] ?? "BoothSync";
}

/**
 * Priority: "{n} failed" > "{pct}%" while jobs run > "Ready to review" (plus "· n need attention")
 * once a sync finished and the user has not opened Sync since > "{screen}".
 * Always followed by "· {project} · BoothSync".
 */
export function useDocumentTitle(pathname: string, project: Project | null, jobs: Job[], stats: JobStats, attention: number) {
  const [ready, setReady] = useState(false);
  const wasActive = useRef(false);
  const onSync = screenName(pathname) === "Sync";

  useEffect(() => {
    if (stats.active > 0) setReady(false);
    else if (wasActive.current && jobs.some((j) => j.kind === "sync" && j.status === "done")) setReady(true);
    wasActive.current = stats.active > 0;
  }, [stats.active, jobs]);

  useEffect(() => {
    if (onSync) setReady(false);
  }, [onSync, pathname]);

  useEffect(() => {
    const tail = [project?.name, "BoothSync"].filter(Boolean).join(" · ");
    let head: string;
    if (stats.failed > 0) head = `${stats.failed} failed`;
    else if (stats.active > 0) head = `${stats.pct}%`;
    else if (ready && !onSync) head = attention > 0 ? `Ready to review · ${attention} ${attention === 1 ? "needs" : "need"} attention` : "Ready to review";
    else head = screenName(pathname);
    // an address with no screen of its own (a wrong link) is just "BoothSync", never "BoothSync · BoothSync"
    document.title = head === tail ? tail : `${head} · ${tail}`;
  }, [pathname, project, stats.failed, stats.active, stats.pct, ready, onSync, attention]);
}
