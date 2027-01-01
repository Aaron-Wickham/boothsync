import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import ImportSkeleton from "../components/ImportSkeleton";
import SyncSkeleton from "../components/SyncSkeleton";
import TimelineSkeleton from "../components/TimelineSkeleton";
import { useSetClock } from "../lib/useSetClock";
import { useEngineLost } from "../lib/engine";
import { TimelineStatusProvider } from "../lib/timelineStatus";
import { LeftAtContext } from "../lib/leftAt";
import { rememberSet } from "../lib/homeList";
import { stepLabel } from "../lib/steps";
import { stepOfPath } from "../lib/timelineStep";
import { ImportHistoryContext, useKeptImportHistory } from "../lib/useImportHistory";
import { describeError } from "../lib/errors";
import { JobsContext, ProjectContext, useProject, type ProjectCoreValue } from "../lib/useProject";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { useLayer } from "../ui/layers";
import { SlowNote } from "../ui/SlowNote";
import AppFrame from "./AppFrame";
import { CrashBoundary } from "./Crash";
import { NextStepSlot } from "./NextStep";

/**
 * Layout for /p/:id/*: loads the project once and hands it to the screen through context.
 *
 * Two contexts (audit U2): `ProjectContext` holds the project and each job's state, and changes only
 * when one of those does; `JobsContext` holds the jobs with their progress, which changes several times
 * a second while jobs run. A screen that reads only the first is not rendered again by a progress tick.
 */
export default function ProjectShell() {
  const { id = "" } = useParams();
  const state = useProject(id);
  const importHistory = useKeptImportHistory(id);
  const lost = useEngineLost();
  const { pathname } = useLocation();
  const onImport = pathname.endsWith("/import");
  const onSync = pathname.endsWith("/sync");
  const onSets = pathname.endsWith("/sets");
  const onTimeline = stepOfPath(pathname) !== null;
  const { project, jobs, jobStatuses, loading, notFound, offline, offlineFolder, error, refetch, upsertJob } = state;
  useSetClock(project?.from_event?.zero_s ?? 0);
  // the set of its event that was open last: what the event's Continue on the Projects home goes back to
  const night = project?.from_event?.event_id;
  useEffect(() => {
    if (night && id) rememberSet(night, id);
  }, [night, id]);

  // built from the fields, not from `state`: `state` is a new object on every progress tick
  const core = useMemo<ProjectCoreValue | null>(
    () => (project ? { project, jobs: jobStatuses, jobStatuses, loading, notFound, offline, offlineFolder, error, refetch, upsertJob, readOnly: lost } : null),
    [project, jobStatuses, loading, notFound, offline, offlineFolder, error, refetch, upsertJob, lost],
  );

  // an event's last step is Sets, and only an event has it: an address for the other kind goes to its own
  const elsewhere = project && (project.event ? onTimeline && "sets" : onSets && "drops");

  // the screen's element is kept while nothing it depends on changed, so the shell rendering for a
  // progress tick (the app bar's job count) doesn't reach down into it
  const body = useMemo(() => {
    if (offline && !core) return <ProjectOffline folder={offlineFolder} onCheck={refetch} />;
    if (notFound) {
      return (
        <main className="screen">
          <h1>This project isn't in BoothSync anymore</h1>
          <p>
            <Link to="/">Back to projects</Link>
          </p>
        </main>
      );
    }
    if (core) {
      return (
        <>
          {offline && <ProjectOffline folder={offlineFolder} onCheck={refetch} over />}
          <ProjectContext.Provider value={core}>
            <NextStepWhile on={!offline}>
              {/* put away while its drive is gone, not taken down: its undo history is there when the drive is back */}
              <main className="workspace" style={offline ? { display: "none" } : undefined}>
                <CrashBoundary where={stepLabel(pathname)} resetKey={pathname}>
                  {elsewhere ? <Navigate to={`/p/${id}/${elsewhere}`} replace /> : <Outlet />}
                </CrashBoundary>
              </main>
            </NextStepWhile>
          </ProjectContext.Provider>
        </>
      );
    }
    if (error) {
      return (
        <main className="workspace">
          {/* nothing answers: the bar above says so, with its own Try again, and the project is read when it is back */}
          {!(lost && error.status === 0) && (
            <Notice tone="error" role="alert" action={{ label: "Try again", onClick: () => void refetch() }}>
              {describeError(error, "Couldn't load this project. Try again.")}
            </Notice>
          )}
          <p>
            <Link to="/">Back to projects</Link>
          </p>
        </main>
      );
    }
    return (
      <main className="workspace" aria-busy="true">
        <span className="sr-only" role="status">
          Loading project
        </span>
        {onImport && <ImportSkeleton />}
        {onSync && <SyncSkeleton />}
        {(onTimeline || onSets) && <TimelineSkeleton />}
        <SlowNote />
      </main>
    );
  }, [core, offline, offlineFolder, notFound, error, lost, refetch, pathname, onImport, onSync, onSets, onTimeline, elsewhere, id]);

  const [leftAt] = useState(() => new Map<string, number>());

  return (
    <TimelineStatusProvider projectId={id}>
      <JobsContext.Provider value={jobs}>
        <ImportHistoryContext.Provider value={importHistory}>
          <LeftAtContext.Provider value={leftAt}>
            <AppFrame projectId={id} state={state}>
              {body}
            </AppFrame>
          </LeftAtContext.Provider>
        </ImportHistoryContext.Provider>
      </JobsContext.Provider>
    </TimelineStatusProvider>
  );
}

/** The app bar's Next goes with the screen it belongs to. */
function NextStepWhile({ on, children }: { on: boolean; children: ReactNode }) {
  const slot = useContext(NextStepSlot);
  return <NextStepSlot.Provider value={on ? slot : null}>{children}</NextStepSlot.Provider>;
}

const nothing = () => {};

/** The project folder can't be reached (its drive is unplugged): not the same as a deleted project. `over`: a screen waits under it, and its keys wait too. */
function ProjectOffline({ folder, onCheck, over = false }: { folder: string | null; onCheck: () => Promise<unknown>; over?: boolean }) {
  useLayer(over, nothing);
  const [checking, setChecking] = useState(false);
  async function check() {
    setChecking(true);
    try {
      await onCheck();
    } finally {
      setChecking(false);
    }
  }
  return (
    <main className="workspace">
      <h1>Project folder is offline</h1>
      {folder ? (
        <p>
          Connect the drive with <span className="path">{folder}</span>, then Check again.
        </p>
      ) : (
        <p>Connect the project's drive, then Check again.</p>
      )}
      <p className="row">
        <Button variant="primary" busy={checking} busyLabel="Checking…" onClick={() => void check()}>
          Check again
        </Button>
        <Link to="/">Back to projects</Link>
      </p>
    </main>
  );
}
