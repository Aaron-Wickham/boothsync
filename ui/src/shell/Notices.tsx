import { Fragment, useEffect, useRef, useState } from "react";
import type { Project } from "../api/types";
import { ENGINE_LOST_COPY } from "../lib/errors";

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

/** The drive (volume root) a path lives on: /Volumes/T7 for external drives, else its first folder. */
const volumeRoot = (p: string) => /^\/Volumes\/[^/]+/.exec(p)?.[0] ?? `/${p.split("/")[1] ?? ""}`;

/**
 * What to plug in: one drive -> the common folder of the missing files; several drives -> each
 * drive's root (a folder shared by two drives would name neither).
 */
export function missingLocations(paths: string[]): string[] {
  const byRoot = new Map<string, string[]>();
  for (const p of paths) byRoot.set(volumeRoot(p), [...(byRoot.get(volumeRoot(p)) ?? []), p]);
  if (byRoot.size === 1) return [commonDir(paths)].filter(Boolean);
  return [...byRoot.keys()];
}

const CHECK_FEEDBACK_MS = 3000;

function stillMissing(p: Project | null): boolean {
  return p === null || p.master_offline || p.cameras.some((c) => c.recordings.some((r) => r.offline));
}

export function OfflineNotice({ project, onCheck }: { project: Project; onCheck: () => Promise<Project | null> }) {
  const [checking, setChecking] = useState(false);
  const [still, setStill] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const offline = project.cameras.flatMap((c) => c.recordings).filter((r) => r.offline);
  if (!offline.length && !project.master_offline) return null;

  async function check() {
    setChecking(true);
    setStill(false);
    const fresh = await onCheck();
    setChecking(false);
    if (stillMissing(fresh)) {
      setStill(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setStill(false), CHECK_FEEDBACK_MS);
    }
  }

  const parts: string[] = [];
  if (offline.length) parts.push(`${offline.length} ${offline.length === 1 ? "recording is" : "recordings are"} offline`);
  if (project.master_offline) parts.push("Master audio is offline");
  const where = missingLocations([
    ...offline.flatMap((r) => r.files),
    ...(project.master_offline && project.master_audio ? [project.master_audio.path] : []),
  ]);
  return (
    <div className="notice notice-bar" role="status">
      <span className="wi warn" aria-hidden="true">
        ▲
      </span>
      <span className="grow">
        {parts.join(". ")}.{where.length > 0 && (where.length > 1 ? " Connect " : " Connect the drive with ")}
        {where.map((d, i) => (
          <Fragment key={d}>
            {i > 0 && (i === where.length - 1 ? " and " : ", ")}
            <span className="mono path" title={d}>
              {d}
            </span>
          </Fragment>
        ))}
        {where.length > 0 && ", then"}
      </span>
      {still && <span className="muted">Still offline.</span>}
      <button className="btn" disabled={checking} onClick={check}>
        {checking ? "Checking…" : "Check again"}
      </button>
    </div>
  );
}

export function EngineLostNotice({ onRetry }: { onRetry: () => Promise<unknown> }) {
  const [checking, setChecking] = useState(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  return (
    <div className="notice error notice-bar" role="alert">
      <span className="grow">{ENGINE_LOST_COPY}</span>
      <button
        className="btn"
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          await onRetry();
          if (mounted.current) setChecking(false);
        }}
      >
        {checking ? "Checking…" : "Try again"}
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
