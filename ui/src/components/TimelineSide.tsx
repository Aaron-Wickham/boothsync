import { memo, useRef, type ReactNode } from "react";
import type { AnalysisData, EffectiveDrop, EffectivePart, Job } from "../api/types";
import {
  analysedFooter,
  barsIn,
  bpmText,
  CHECK_ROWS,
  confidenceText,
  COPY,
  dropDescription,
  dropName,
  dropReasons,
  editCount,
  energyLevel,
  fmtRange,
  fmtShort,
  fmtTime,
  nearestBeat,
  orphanLines,
  partLabel,
  partSong,
  provenance,
  songBpmText,
  songName,
  toCheck,
  unsureSummary,
  type CheckItem,
  type MapState,
  type Resolved,
} from "../lib/songMap";
import JobProgress from "./JobProgress";
import type { SelectFn } from "./SongMap";

interface Props {
  state: MapState;
  selection: Resolved | null;
  onSelect: SelectFn;
  /** ⇧N: select and seek to the next thing to check */
  onCheckNext: () => void;
  /** POST /analysis (Retry / Re-run analysis) */
  onRerun: () => void;
  /** why Retry / Re-run analysis is disabled (shown beside the button), or null */
  rerunBlocked: string | null;
  /** GET the analysis again (after a failed load) */
  onReload: () => void;
  /** why the last re-run failed to start */
  rerunError: string | null;
  /** the running analysis job, for the progress bar */
  job: Job | null;
  /** whole minutes left for that job, once known */
  etaMin: number | null;
  /** Task 9: the edit buttons of a variant (drop nudges, Remove drop, Make it a drop, names, Move beat 1, ...) */
  renderActions?: (item: Resolved) => ReactNode;
  /** Task 9: "Reset edits…" beside "Your edits: {n}" */
  editsAction?: ReactNode;
  /** Task 9: the ⋯ menu in the panel header (same items as the context menu) */
  headerMenu?: ReactNode;
  /** the edit's controls for a selected part: Cut every, Cameras, Re-roll this part */
  partExtras?: (part: EffectivePart) => ReactNode;
  /** Drops step: a song or section is shown here instead of the Drops panel; this goes back to it */
  onBack?: () => void;
  /** possible song changes in the summary: hear one, start a song there, or say it isn't one (null: read-only) */
  songMaybe?: SongMaybeActions | null;
}

export interface SongMaybeActions {
  play: (t: number) => void;
  accept: (t: number) => void;
  dismiss: (t: number) => void;
}

/** The change-of-sound points too faint to split songs on their own: each one heard, then a song or not. */
function SongMaybes({ a, act }: { a: AnalysisData; act?: SongMaybeActions | null }) {
  const list = a.song_maybes ?? [];
  const head = useRef<HTMLHeadingElement>(null);
  if (!list.length) return null;
  // the row goes once answered: focus waits on the heading, never on the page
  const answer = (fn: (t: number) => void, t: number) => {
    fn(t);
    head.current?.focus();
  };
  return (
    <div className="stack-tight">
      <h3 className="side-sub" ref={head} tabIndex={-1}>
        Possible new songs
      </h3>
      <p className="muted help">The sound changes here, but not clearly enough to start a song. New songs become chapters.</p>
      <ul className="rows song-maybes" aria-label="Possible new songs">
        {list.map((t) => (
          <li key={t} className="row song-maybe">
            <button type="button" className="btn ghost" onClick={() => act?.play(t)} aria-label={`Play from 2 bars before ${fmtShort(t)}`}>
              <span aria-hidden="true">▶</span> <span className="mono">{fmtShort(t)}</span>
            </button>
            <span className="grow" />
            <button type="button" className="btn" disabled={!act} onClick={() => act && answer(act.accept, t)}>
              New song here
            </button>
            <button type="button" className="btn ghost" disabled={!act} onClick={() => act && answer(act.dismiss, t)}>
              Not a new song
            </button>
          </li>
        ))}
      </ul>
      {!act && <p className="muted disabled-reason">Re-run the analysis to answer these.</p>}
    </div>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const EPS = 1e-6;

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.map(([term, value]) => (
        <div key={term} className="fact">
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const mono = (text: string) => <span className="mono">{text}</span>;

function Progress({ job, etaMin }: { job: Job; etaMin: number | null }) {
  return (
    <div className="row">
      <div className="grow">
        <JobProgress job={job} label="Music analysis" />
      </div>
      {etaMin != null && <span className="job-eta">{`~${etaMin} min`}</span>}
    </div>
  );
}

const dropsIn = (a: AnalysisData, start: number, end: number) => a.drops.filter((d) => d.t >= start - EPS && d.t < end - EPS);
const dropCounts = (drops: EffectiveDrop[]) => {
  const n = drops.filter((d) => d.visible).length;
  return `${plural(n, "drop")} · ${drops.length - n} possible`;
};
const barsText = (b: [number, number] | null) => (b ? `${b[0]}–${b[1]} · ${plural(b[1] - b[0] + 1, "bar")}` : "");

function title(a: AnalysisData | null, sel: Resolved | null): string {
  if (!a || !sel) return "Song map";
  switch (sel.kind) {
    case "drop":
    case "possible":
      return dropName(a, sel.drop);
    case "song":
      return songName(sel.song, sel.index);
    case "boundary":
      return "Song boundary";
    case "part": {
      const s = partSong(a, sel.part);
      return `${partLabel(sel.part)}${s ? ` · ${songName(s.song, s.index)}` : ""}`;
    }
    case "range":
      return `${sel.parts.length} parts selected`;
    case "unsure":
      return "Beat unsure";
    case "contested":
      return "Bar start unsure";
  }
}

function DropBody({ a, d }: { a: AnalysisData; d: EffectiveDrop }) {
  const beat = nearestBeat(a.grid, d.t);
  const reasons = dropReasons(d);
  return (
    <>
      <Facts rows={[["Time", mono(fmtTime(d.t))], ["Bar", String(d.bar)], ...(d.visible && beat ? [["Beat", String(beat.beat_in_bar)] as [string, ReactNode]] : [])]} />
      <p>
        {dropDescription(d)} {confidenceText(d)}
        {d.visible && (
          <>
            <br />
            {provenance(d)}
          </>
        )}
      </p>
      {!d.visible && <p className="muted">{COPY.possibleConsequence}</p>}
      {reasons.length > 0 && (
        <ul className="reasons">
          {reasons.map((r) => (
            <li key={r.text} className={`reason${r.level === "info" ? " info" : ""}`}>
              <span className={`wi ${r.level === "info" ? "info" : "warn"}`} aria-hidden="true">
                {r.level === "info" ? "ⓘ" : "▲"}
              </span>
              {r.level === "info" && <span className="sr-only">Note: </span>}
              <span>{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ItemBody({ a, sel }: { a: AnalysisData; sel: Resolved }) {
  switch (sel.kind) {
    case "drop":
    case "possible":
      return <DropBody a={a} d={sel.drop} />;
    case "song": {
      const s = sel.song;
      return (
        <Facts
          rows={[
            ["Range", mono(fmtRange(s.start, s.end))],
            ...(barsIn(a.grid, s.start, s.end) ? [["Bars", (barsIn(a.grid, s.start, s.end) ?? []).join("–")] as [string, ReactNode]] : []),
            ...(songBpmText(a.grid, s) ? [["Tempo", songBpmText(a.grid, s)] as [string, ReactNode]] : []),
            ["Drops", dropCounts(dropsIn(a, s.start, s.end))],
          ]}
        />
      );
    }
    case "boundary": {
      const bar = barsIn(a.grid, sel.t, a.songs[sel.index].end)?.[0];
      return (
        <Facts
          rows={[
            ["Time", mono(fmtTime(sel.t))],
            ...(bar ? [["Bar", String(bar)] as [string, ReactNode]] : []),
            ["Between", `${songName(a.songs[sel.index - 1], sel.index - 1)} and ${songName(a.songs[sel.index], sel.index)}`],
          ]}
        />
      );
    }
    case "part": {
      const p = sel.part;
      const bars = barsIn(a.grid, p.start, p.end);
      const energy = energyLevel(a.energy, bars);
      return (
        <Facts
          rows={[
            ...(p.name ? [["Kind", partLabel({ kind: p.kind, name: null })] as [string, ReactNode]] : []),
            ["Range", mono(fmtRange(p.start, p.end))],
            ...(bars ? [["Bars", barsText(bars)] as [string, ReactNode]] : []),
            ...(energy ? [["Energy", energy] as [string, ReactNode]] : []),
          ]}
        />
      );
    }
    case "range":
      return (
        <Facts
          rows={[
            ["Range", mono(fmtRange(sel.start, sel.end))],
            ...(barsIn(a.grid, sel.start, sel.end) ? [["Bars", barsText(barsIn(a.grid, sel.start, sel.end))] as [string, ReactNode]] : []),
          ]}
        />
      );
    case "unsure":
    case "contested": {
      const [s, e] = sel.span;
      return (
        <>
          <Facts
            rows={[
              ["Range", mono(fmtRange(s, e))],
              ...(sel.kind === "contested" ? [["Bars", plural(((b) => (b ? b[1] - b[0] + 1 : 0))(barsIn(a.grid, s, e)), "bar")] as [string, ReactNode]] : []),
            ]}
          />
          <p>{sel.kind === "unsure" ? COPY.beatUnsure : COPY.barStartUnsure}</p>
        </>
      );
    }
  }
}

/** `onCheckNext` null: the queue belongs to an out-of-date analysis; list it, but offer no walk through it. */
function Summary({ a, onSelect, onCheckNext, editsAction, songMaybe }: { a: AnalysisData; onSelect: SelectFn; onCheckNext: (() => void) | null; editsAction?: ReactNode; songMaybe?: SongMaybeActions | null }) {
  const items = toCheck(a);
  const visible = a.drops.filter((d) => d.visible).length;
  const unsure = unsureSummary(a.grid);
  const edits = editCount(a.overrides);
  const orphans = orphanLines(a.overrides);
  const bpm = bpmText(a.grid.tempo.map(([, b]) => b));
  const go = (c: CheckItem) => onSelect({ kind: c.kind, t: c.t }, c.t);
  return (
    <>
      <div>
        <p>{`${plural(a.songs.length, "song")}${bpm ? ` · ${bpm}` : ""}`}</p>
        <p>{`${plural(visible, "drop")} · ${a.drops.length - visible} possible`}</p>
      </div>
      {visible === 0 && <p className="muted">{COPY.noDrops}</p>}
      {a.songs.length === 1 && !(a.song_maybes ?? []).length && !a.tracklist_note && <p className="muted">{COPY.oneSong}</p>}
      {a.tracklist_note && <p className="drops-chip">{a.tracklist_note}</p>}
      <SongMaybes a={a} act={songMaybe} />
      {items.length > 0 && (
        <div>
          <h3 className="side-sub">To check</h3>
          <ul className="rows check-rows" aria-label="To check">
            {items.slice(0, CHECK_ROWS).map((c) => (
              <li key={`${c.kind}${c.t}`}>
                <button type="button" className="check-row" onClick={() => go(c)}>
                  <span className={`wi ${c.kind === "drop" ? "warn" : "warn dotted"}`} aria-hidden="true">
                    {c.kind === "drop" ? "▲" : "┈"}
                  </span>
                  <span className="clamp">{c.label}</span>
                </button>
              </li>
            ))}
          </ul>
          {onCheckNext && (
            <div className="row">
              {items.length > CHECK_ROWS && (
                <button type="button" className="btn ghost" onClick={onCheckNext}>
                  {`+${items.length - CHECK_ROWS} more`}
                </button>
              )}
              <button type="button" className="btn" onClick={onCheckNext}>
                Check next
              </button>
            </div>
          )}
        </div>
      )}
      {unsure && (
        <p className="reason info">
          <span className="hatch-swatch" aria-hidden="true" />
          {unsure}
        </p>
      )}
      {edits > 0 && (
        <div className="row">
          <span className="grow">{`Your edits: ${edits}`}</span>
          {editsAction}
        </div>
      )}
      {orphans.length > 0 && (
        <details className="reason-why orphans">
          <summary>
            <span className="wi info" aria-hidden="true">
              ⓘ
            </span>
            {`${orphans.length} of your edits no longer match the new analysis and have no effect.`}
          </summary>
          <ul className="reasons">
            {orphans.map((o) => (
              <li key={o} className="reason info">
                {o}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="muted side-footer">{analysedFooter(a.created_at, a.timings)}</p>
    </>
  );
}

/**
 * The panel shows an amber of its own: Re-run analysis (cancelled, or stale with no job running) or Make it a drop
 * (a possible drop selected). The strip above then holds its amber back (one per state).
 */
export function sidePrimary(state: MapState, job: Job | null, selection: Resolved | null): boolean {
  if (state.loadFailed) return false;
  if (state.phase === "idle" || (state.phase === "stale" && !(state.live && job))) return true;
  return !!state.data && selection?.kind === "possible";
}

/** The docked panel beside the timeline: summary and To check, or the selected item's facts; analysis states. */
function TimelineSide(props: Props) {
  const { state, selection, onSelect, onCheckNext, onRerun, onReload, rerunBlocked, rerunError, job, etaMin, renderActions, editsAction, headerMenu, partExtras, onBack, songMaybe } = props;
  const a = state.data;
  const sel = a ? selection : null;
  // the disabled reason is plain text beside the control, never only a tooltip
  const rerunBtn = (label: string, primary = false) => (
    <div className="stack-tight">
      <button type="button" className={`btn${primary ? " primary" : ""}`} disabled={!!rerunBlocked} onClick={onRerun}>
        {label}
      </button>
      {rerunBlocked && <p className="muted disabled-reason">{rerunBlocked}</p>}
    </div>
  );

  let status: ReactNode = null;
  if (state.loadFailed) {
    status = (
      <div className="notice error">
        <p className="grow">{COPY.loadFailed}</p>
        <button type="button" className="btn" onClick={onReload}>
          Try again
        </button>
      </div>
    );
  } else if (state.phase === "idle") {
    status = (
      <div className="stack">
        <div className="notice">
          <p className="grow">{COPY.cancelled}</p>
        </div>
        {rerunBtn("Re-run analysis", true)}
      </div>
    );
  } else if (state.phase === "failed" && state.failure) {
    status = (
      <div className="notice error">
        <div className="grow">
          <p>{state.failure.text}</p>
          {state.failure.detail && (
            <details className="reason-why">
              <summary>Why</summary>
              <p>{state.failure.detail}</p>
            </details>
          )}
        </div>
        {rerunBtn(state.failure.action === "retry" ? "Try again" : "Re-run analysis")}
      </div>
    );
  } else if (state.phase === "stale") {
    status = (
      <div className="stack">
        <div className="notice">
          <p className="grow">{state.staleNotice ?? COPY.staleNotice}</p>
        </div>
        {state.live && job ? <Progress job={job} etaMin={etaMin} /> : rerunBtn("Re-run analysis", true)}
      </div>
    );
  } else if ((state.phase === "queued" || state.phase === "running" || (state.phase === "ready" && state.live)) && job) {
    status = <Progress job={job} etaMin={etaMin} />;
  }

  let body: ReactNode = null;
  if (state.phase === "offline") body = <p className="muted">{COPY.offline}</p>;
  else if (state.phase === "queued" && !job) body = <p className="muted">{COPY.queued}</p>;
  else if (a && state.noBeats)
    body = (
      <>
        <p>{COPY.noBeats}</p>
        <p className="muted side-footer">{analysedFooter(a.created_at, a.timings)}</p>
      </>
    );
  else if (a && sel)
    body = (
      <>
        <ItemBody a={a} sel={sel} />
        {renderActions?.(sel)}
        {sel.kind === "part" && partExtras?.(sel.part)}
      </>
    );
  else if (a) body = <Summary a={a} onSelect={onSelect} onCheckNext={state.dim ? null : onCheckNext} editsAction={editsAction} songMaybe={state.dim || state.readOnly ? null : songMaybe} />;

  return (
    <section className="tl-side panel" aria-label="Song map details">
      <div className="panel-head">
        <h2 className="grow side-title">{title(a, sel)}</h2>
        {onBack && (
          <button type="button" className="btn ghost" onClick={onBack}>
            Back to drops
          </button>
        )}
        {headerMenu}
      </div>
      <div className="panel-body stack">
        {status}
        {rerunError && (
          <p className="field-error" role="alert">
            {rerunError}
          </p>
        )}
        {/* an out-of-date map reads at the disabled 45%, like the strip */}
        {body && <div className={`side-body stack${state.dim ? " dim" : ""}`}>{body}</div>}
      </div>
    </section>
  );
}

export default memo(TimelineSide);
