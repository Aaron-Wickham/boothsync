import { EmptyState } from "../../ui/EmptyState";
import { Link } from "react-router-dom";
import type { MasterState } from "../Timeline";

interface Props {
  projectId: string;
  master: MasterState;
  cameras: number;
  /** the address names a clip that isn't there */
  clipGone: boolean;
  /** the step's own panel says a camera is missing */
  wantsCamera: boolean;
}

/** What the timeline says when the music, the cameras or the open clip isn't there, and where to go. */
export function NothingYet({ projectId, master, cameras, clipGone, wantsCamera }: Props) {
  return (
    <>
      {master === "unset" && cameras > 0 && (
        <div className="notice stack-gap" role="status">
          <span className="grow">Add the music on Import. Everything lines up to it.</span>
          <Link to={`/p/${projectId}/import`}>Go to Import</Link>
        </div>
      )}
      {clipGone && (
        <div className="panel panel-body stack-gap tl-empty" role="status">
          <EmptyState
            icon="clips"
            title="Clip not found"
            hint="It may have been deleted."
            action={
              <Link className="btn primary" to={`/p/${projectId}/clips`}>
                Back to clips
              </Link>
            }
          />
        </div>
      )}
      {cameras === 0 && !wantsCamera && (
        // an empty project's later steps (audit U20): one clear way back to Import, never an empty timeline
        <div className="panel panel-body stack-gap tl-empty" role="status">
          <EmptyState
            icon="footage"
            title={master === "unset" ? "Nothing imported yet" : "No footage yet"}
            hint={master === "unset" ? "Add the music and your cameras on Import." : "Add your cameras on Import. The music is already in."}
            action={
              <Link className={master === "unset" ? "btn primary" : "btn"} to={`/p/${projectId}/import`}>
                Go to Import
              </Link>
            }
          />
        </div>
      )}
    </>
  );
}
