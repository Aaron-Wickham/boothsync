import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Project } from "../api/types";
import { useEngineEvents } from "../lib/engine";
import { ENGINE_LOST_COPY } from "../lib/errors";
import { colourTrouble, onColourTrouble, retryColours } from "../lib/liveColour";
import { Notice } from "../ui/Notice";
import { soundRows } from "../lib/roomSound";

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
  return p === null || anyOffline(p);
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

  const offline = soundRows(project).flatMap((c) => c.recordings).filter((r) => r.offline);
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
  if (project.master_offline) parts.push("The music is offline");
  const where = missingLocations([
    ...offline.flatMap((r) => r.files),
    ...(project.master_offline && project.master_audio ? [project.master_audio.path] : []),
  ]);
  return (
    <Notice bar tone="warning" role="status" action={{ label: checking ? "Checking…" : "Check again", disabled: checking, onClick: () => void check() }}>
      {parts.join(". ")}.{where.length > 0 && (where.length > 1 ? " Connect " : " Connect the drive with ")}
      {where.map((d, i) => (
        <Fragment key={d}>
          {i > 0 && (i === where.length - 1 ? " and " : ", ")}
          <span className="path" title={d}>
            {d}
          </span>
        </Fragment>
      ))}
      {where.length > 0 && "."}
      {still && <span className="muted"> Still offline.</span>}
    </Notice>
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
  async function retry() {
    setChecking(true);
    await onRetry();
    if (mounted.current) setChecking(false);
  }
  return (
    <Notice bar tone="error" role="alert" action={{ label: checking ? "Checking…" : "Try again", disabled: checking, onClick: () => void retry() }}>
      {ENGINE_LOST_COPY}
    </Notice>
  );
}

const CANT_SHOW = { chip: "the color", detail: "Detail" };

/** A picture on screen isn't in its color. `onColour`: on the Color step, whose panel says itself that this Mac can't draw it. */
export function ColourNotice({ onColour }: { onColour: boolean }) {
  const trouble = useSyncExternalStore(onColourTrouble, colourTrouble);
  useEngineEvents((e) => e.type === "reconnected" && retryColours());
  if (!trouble || (trouble === "chip" && onColour)) return null;
  if (trouble === "table")
    return (
      <Notice bar tone="warning" role="status" action={{ label: "Try again", onClick: retryColours }}>
        Couldn't load the color of the picture.
      </Notice>
    );
  return (
    <Notice bar tone="warning" role="status">
      {`This Mac can't show ${CANT_SHOW[trouble]} here. The video you save still has it.`}
    </Notice>
  );
}

/** Something of the project's is on a drive that isn't connected. */
export const anyOffline = (p: Project) => p.master_offline || soundRows(p).some((c) => c.recordings.some((r) => r.offline));

/** Visually hidden polite live region. */
export function LiveAnnouncer({ message }: { message: string }) {
  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}
