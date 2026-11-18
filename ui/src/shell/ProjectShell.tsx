import { useState } from "react";
import { Link, Outlet, useLocation, useParams } from "react-router-dom";
import ImportSkeleton from "../components/ImportSkeleton";
import SyncSkeleton from "../components/SyncSkeleton";
import TimelineSkeleton from "../components/TimelineSkeleton";
import { useEngineLost } from "../lib/engine";
import { TimelineStatusProvider } from "../lib/timelineStatus";
import { stepOfPath } from "../lib/timelineStep";
import { describeError } from "../lib/errors";
import { ProjectContext, useProject } from "../lib/useProject";
import AppFrame from "./AppFrame";

/** Layout for /p/:id/*: loads the project once and hands it to the screen through context. */
export default function ProjectShell() {
  const { id = "" } = useParams();
  const state = useProject(id);
  const lost = useEngineLost();
  const { pathname } = useLocation();
  const onImport = pathname.endsWith("/import");
  const onSync = pathname.endsWith("/sync");
  const onTimeline = stepOfPath(pathname) !== null;
  const { project } = state;

  let body;
  if (state.offline) {
    body = <ProjectOffline folder={state.offlineFolder} onCheck={state.refetch} />;
  } else if (state.notFound) {
    body = (
      <main className="workspace">
        <h1>This project isn't in MultiCut anymore.</h1>
        <p>
          <Link to="/">Back to projects</Link>
        </p>
      </main>
    );
  } else if (project) {
    body = (
      <ProjectContext.Provider value={{ ...state, project, readOnly: lost }}>
        <main className="workspace">
          <Outlet />
        </main>
      </ProjectContext.Provider>
    );
  } else if (state.error) {
    body = (
      <main className="workspace">
        <div className="notice error" role="alert">
          <span className="grow">{describeError(state.error, "Couldn't load this project. Try again.")}</span>
          <button className="btn" onClick={() => void state.refetch()}>
            Try again
          </button>
        </div>
        <p>
          <Link to="/">Back to projects</Link>
        </p>
      </main>
    );
  } else {
    body = (
      <main className="workspace" aria-busy="true">
        <span className="sr-only" role="status">
          Loading project
        </span>
        {onImport && <ImportSkeleton />}
        {onSync && <SyncSkeleton />}
        {onTimeline && <TimelineSkeleton />}
      </main>
    );
  }

  return (
    <TimelineStatusProvider projectId={id}>
      <AppFrame projectId={id} state={state}>
        {body}
      </AppFrame>
    </TimelineStatusProvider>
  );
}

/** The project folder can't be reached (its drive is unplugged): not the same as a deleted project. */
function ProjectOffline({ folder, onCheck }: { folder: string | null; onCheck: () => Promise<unknown> }) {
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
      <h1>Project folder is offline.</h1>
      {folder ? (
        <p>
          Connect the drive with <span className="mono">{folder}</span>, then Check again.
        </p>
      ) : (
        <p>Connect the project's drive, then Check again.</p>
      )}
      <p className="row">
        <button className="btn primary" disabled={checking} onClick={() => void check()}>
          {checking ? "Checking…" : "Check again"}
        </button>
        <Link to="/">Back to projects</Link>
      </p>
    </main>
  );
}
