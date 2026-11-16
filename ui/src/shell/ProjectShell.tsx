import { Link, Outlet, useParams } from "react-router-dom";
import { useEngineLost } from "../lib/engine";
import { ProjectContext, useProject } from "../lib/useProject";
import AppFrame from "./AppFrame";

/** Layout for /p/:id/*: loads the project once and hands it to the screen through context. */
export default function ProjectShell() {
  const { id = "" } = useParams();
  const state = useProject(id);
  const lost = useEngineLost();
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
          <span className="grow">Couldn't load this project: {state.error.detail || state.error.code}</span>
          <button className="btn" onClick={state.refetch}>
            Retry
          </button>
        </div>
      </main>
    );
  } else {
    body = (
      <main className="workspace" aria-busy="true">
        <span className="skeleton" style={{ height: 22, width: 160 }} />
      </main>
    );
  }

  return (
    <AppFrame projectId={id} state={state}>
      {body}
    </AppFrame>
  );
}
