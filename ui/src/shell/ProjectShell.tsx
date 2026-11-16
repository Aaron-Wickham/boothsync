import { Link, Outlet, useLocation, useParams } from "react-router-dom";
import ImportSkeleton from "../components/ImportSkeleton";
import SyncSkeleton from "../components/SyncSkeleton";
import TimelineSkeleton from "../components/TimelineSkeleton";
import { useEngineLost } from "../lib/engine";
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
  const onTimeline = pathname.endsWith("/timeline");
  const { project } = state;

  let body;
  if (state.notFound) {
    body = (
      <main className="workspace">
        <h1>This project isn't in SetCut anymore.</h1>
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
            Retry
          </button>
        </div>
      </main>
    );
  } else {
    body = (
      <main className="workspace" aria-busy="true">
        <span className="sr-only" role="status">
          Loading project
        </span>
        <span className="skeleton title-skel" aria-hidden="true" />
        {onImport && <ImportSkeleton />}
        {onSync && <SyncSkeleton />}
        {onTimeline && <TimelineSkeleton />}
      </main>
    );
  }

  return (
    <AppFrame projectId={id} state={state}>
      {body}
    </AppFrame>
  );
}
