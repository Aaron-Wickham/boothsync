/**
 * What the continuity check (engine edit/continuity.py) found in the final cut: "N things to look at", one row
 * per issue (its time and one short line); a row jumps the playhead there. Nothing shows when the cut is clean.
 * Also the Cuts strip's line for recordings left out of the automatic edit until they are synced.
 */
import { useId } from "react";
import { Link } from "react-router-dom";
import type { Issue } from "../api/types";
import { formatDuration } from "../lib/timecode";

export function issuesTitle(n: number): string {
  return n === 1 ? "1 thing to look at" : `${n} things to look at`;
}

export function IssueList({ issues, onJump }: { issues: Issue[] | undefined; onJump: (t: number) => void }) {
  const id = useId();
  if (!issues?.length) return null;
  return (
    <section className="issue-list stack-tight" aria-labelledby={id}>
      <h3 id={id} className="issue-title">
        {issuesTitle(issues.length)}
      </h3>
      <ul className="issue-rows">
        {issues.map((x, i) => (
          <li key={`${x.kind}-${x.t}-${i}`}>
            <button type="button" className="issue-row" onClick={() => onJump(x.t)}>
              <span className="mono-times muted issue-time">{formatDuration(Math.floor(x.t))}</span>{" "}
              <span className="issue-text">{x.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "2 recordings wait for sync." and a link to Sync; nothing when none waits. */
export function WaitingSync({ projectId, n }: { projectId: string; n: number }) {
  if (n <= 0) return null;
  return (
    <span className="waiting-sync muted">
      {n === 1 ? "1 recording waits for sync." : `${n} recordings wait for sync.`}{" "}
      <Link className="next-step-link" to={`/p/${projectId}/sync`}>
        Sync
      </Link>
    </span>
  );
}
