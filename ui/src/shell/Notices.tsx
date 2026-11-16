import type { Project } from "../api/types";

/** Longest shared directory of the given file paths ("" when they share none). */
export function commonDir(paths: string[]): string {
  if (!paths.length) return "";
  const dirs = paths.map((p) => p.split("/").slice(0, -1));
  let n = dirs[0].length;
  for (const d of dirs) {
    let i = 0;
    while (i < n && i < d.length && d[i] === dirs[0][i]) i++;
    n = i;
  }
  const joined = dirs[0].slice(0, n).join("/");
  return joined === "" && dirs[0][0] === "" && n > 0 ? "/" : joined;
}

export function OfflineNotice({ project, onCheck }: { project: Project; onCheck: () => void }) {
  const offline = project.cameras.flatMap((c) => c.recordings).filter((r) => r.offline);
  if (!offline.length && !project.master_offline) return null;
  const parts: string[] = [];
  if (offline.length) parts.push(`${offline.length} ${offline.length === 1 ? "recording is" : "recordings are"} offline`);
  if (project.master_offline) parts.push("Master audio is offline");
  const missing = [...offline.flatMap((r) => r.files), ...(project.master_offline && project.master_audio ? [project.master_audio.path] : [])];
  const dir = commonDir(missing);
  return (
    <div className="notice notice-bar" role="status">
      <span className="wi warn" aria-hidden="true">
        ▲
      </span>
      <span className="grow">
        {parts.join(". ")}.{dir && " Connect the drive with "}
        {dir && <span className="mono path">{dir}</span>}
        {dir && ", then"}
      </span>
      <button className="btn" onClick={onCheck}>
        Check again
      </button>
    </div>
  );
}

export function EngineLostNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="notice error notice-bar" role="alert">
      <span className="grow">Can't reach the engine. Start it with SetCut.command, then retry.</span>
      <button className="btn" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

/** Visually hidden polite live region. */
export function LiveAnnouncer({ message }: { message: string }) {
  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}
