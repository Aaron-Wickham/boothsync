import { SlowNote } from "../../ui/SlowNote";
import { COPY, type MapState } from "../../lib/songMap";
import { Button } from "../../ui/Button";

/** Analysis states, in place of the list. */
export function StateView({ state, onRerun, onReload, rerunBlocked }: { state: MapState; onRerun: () => void; onReload: () => void; rerunBlocked: string | null }) {
  const retry = (onClick: () => void, blocked: string | null = null) => (
    <div className="group">
      <Button variant="primary" disabled={!!blocked} onClick={onClick}>
        Try again
      </Button>
      {blocked && <p className="t-caption disabled-reason">{blocked}</p>}
    </div>
  );
  if (state.loadFailed) return <>{<p>{COPY.loadFailed}</p>}{retry(onReload)}</>;
  if (state.data && state.noBeats) return <p>{COPY.noBeats}</p>;
  switch (state.phase) {
    case "loading":
      return (
        <>
          <p className="t-label">Loading the music analysis…</p>
          <SlowNote />
        </>
      );
    case "unset":
      return <p className="t-label">{COPY.noMaster}</p>;
    case "offline":
      return <p className="t-label">{COPY.offline}</p>;
    case "queued":
      return <p className="t-label">{COPY.queued}</p>;
    case "running":
      return <p>{`Analyzing the music… ${state.pct ?? 0}%`}</p>;
    case "idle":
      return (
        <>
          <p>{COPY.cancelled}</p>
          {retry(onRerun, rerunBlocked)}
        </>
      );
    case "stale":
      return (
        <>
          <p>{state.staleNotice ?? COPY.staleNotice}</p>
          {state.live ? <p className="t-label">{`${state.staleProgress ?? COPY.staleProgress} ${state.pct ?? 0}%`}</p> : retry(onRerun, rerunBlocked)}
        </>
      );
    case "failed":
      return (
        <>
          <p>{state.failure?.text ?? COPY.failed}</p>
          {state.failure?.detail && (
            <details className="reason-why">
              <summary>Why</summary>
              <p>{state.failure.detail}</p>
            </details>
          )}
          {retry(onRerun, rerunBlocked)}
        </>
      );
    default:
      return <p className="t-label">Loading the music analysis…</p>;
  }
}
