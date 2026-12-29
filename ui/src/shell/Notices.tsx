import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { LocateLine } from "../components/LocateLine";
import type { Project, Recording } from "../api/types";
import { missingFiles, musicGone, offlineRecordings, recGone } from "../lib/missing";
import { useLocate } from "../lib/useLocate";
import { Button } from "../ui/Button";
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

function stillMissing(p: Project | null): boolean {
  return p === null || anyOffline(p);
}

/** What can't be read, and where it was: a drive to connect, or files that were moved or deleted. */
function offlineWords(project: Project, offline: Recording[]): { parts: string[]; where: string[] } {
  const parts: string[] = [];
  const n = offline.length;
  const gone = offline.filter(recGone);
  const some = `${n} ${n === 1 ? "recording" : "recordings"}`;
  const is = n === 1 ? "is" : "are";
  if (n) parts.push(gone.length === n ? `${some} ${n === 1 ? "was" : "were"} moved or deleted` : `${some} ${is} offline`);
  const lost = musicGone(project);
  if (project.master_offline) parts.push(lost ? "The music was moved or deleted" : "The music is offline");
  // some on a drive, some gone: no one drive brings them all back
  const mixed = gone.length > 0 && gone.length < n;
  const where = missingLocations([
    ...(mixed ? [] : offline.filter((r) => !recGone(r)).flatMap(missingFiles)),
    ...(!mixed && project.master_offline && !lost && project.master_audio ? [project.master_audio.path] : []),
  ]);
  return { parts, where };
}

export function OfflineNotice({ project, onCheck }: { project: Project; onCheck: () => Promise<Project | null> }) {
  const [checking, setChecking] = useState(false);
  const offline = offlineRecordings(project);
  const on = offline.length > 0 || project.master_offline;
  const find = useLocate(project.id, undefined, on, onCheck);
  if (!on) return null;

  async function check() {
    setChecking(true);
    find.say(null);
    const fresh = await onCheck();
    setChecking(false);
    if (stillMissing(fresh)) find.say({ text: offline.some(recGone) || musicGone(project) ? "Still not there." : "Still offline.", refused: false });
  }

  const { parts, where } = offlineWords(project, offline);
  return (
    <Notice
      bar
      tone="warning"
      role="status"
      action={
        <div className="row">
          <Button busy={checking} busyLabel="Checking…" disabled={find.busy} onClick={() => void check()}>
            Check again
          </Button>
          <Button busy={find.looking} busyLabel="Looking…" disabled={checking || find.busy} aria-label={find.looking ? undefined : "Locate the missing files"} onClick={() => void find.locate()}>
            Locate…
          </Button>
        </div>
      }
    >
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
      <LocateLine line={find.line} />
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
