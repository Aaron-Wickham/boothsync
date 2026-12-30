import { intensityWord, shapeWhy, songKeyTitle } from "../lib/musicWords";
import { memo, useRef, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Panel } from "../ui/Panel";
import { Row } from "../ui/Row";
import { Rows } from "../ui/Rows";
import { Section } from "../ui/Section";
import { StatusDot } from "../ui/StatusDot";
import { minutesText } from "../lib/timeLeft";
import { Note } from "./Note";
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
  /** the edit's controls for a selected part: Cut every, Cameras, Re-cut this section */
  partExtras?: (part: EffectivePart) => ReactNode;
  /** Drops step: a song or section is shown here instead of the Drops panel; this goes back to it */
  onBack?: () => void;
  /** the other steps: puts away what is picked, and this panel with it */
  onClose?: () => void;
  /** possible song changes in the summary: hear one, start a song there, or say it isn't one (null: read-only) */
  songMaybe?: SongMaybeActions | null;
  /** the step panel beside it holds the screen's one accent: Re-run analysis is a plain button then */
  quiet?: boolean;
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
    <Section title="Possible new songs" value={list.length} tip={MAYBE_HELP} titleRef={head}>
      <p className="sr-only">{MAYBE_HELP}</p>
      <ul className="row-list song-maybes" aria-label="Possible new songs">
        {list.map((t) => (
          <li key={t} className="song-maybe">
            <Button variant="ghost" size="sm" onClick={() => act?.play(t)} aria-label={`Play from 2 bars before ${fmtShort(t)}`}>
              <Icon name="play" />
              <span className="t-data">{fmtShort(t)}</span>
            </Button>
            <span className="grow" />
            <Button size="sm" aria-label={`New song at ${fmtShort(t)}`} disabled={!act} onClick={() => act && answer(act.accept, t)}>
              New song
            </Button>
            <Button size="sm" aria-label={`No new song at ${fmtShort(t)}`} disabled={!act} onClick={() => act && answer(act.dismiss, t)}>
              No
            </Button>
          </li>
        ))}
      </ul>
      {!act && <p className="t-caption disabled-reason">Re-run the analysis to answer these.</p>}
    </Section>
  );
}

const MAYBE_HELP = "The sound changes here, but not clearly enough to start a song. New songs become chapters.";

/** A section's name in words: the timeline's label without its rising or mixing mark. */
const partWords = (p: Parameters<typeof partLabel>[0]) => partLabel(p);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const EPS = 1e-6;

/** The exact times are for a screen reader: the panel says them once, short, above the list. */
const SPOKEN = new Set(["Range", "Time"]);

/** What the panel shows of an item: its span, then its facts, one to a line. */
function Brief({ span, rows }: { span: string; rows: [string, ReactNode][] }) {
  return (
    <div className="side-brief">
      <p className="t-data" aria-hidden="true">
        {span}
      </p>
      <dl className="facts">
        {rows.map(([term, value]) => (
          <div key={term} className={SPOKEN.has(term) ? "fact sr-only" : "fact"}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** "10:01 – 13:54" (the facts keep the exact times). */
/** "3:35 – 3:50"; a stretch inside one second is that one time */
const shortRange = (a: number, b: number) => (fmtShort(a) === fmtShort(b) ? fmtShort(a) : `${fmtShort(a)} – ${fmtShort(b)}`);

const mono = (text: string) => <span className="mono">{text}</span>;

function Progress({ job, etaMin }: { job: Job; etaMin: number | null }) {
  return (
    <div className="row">
      <div className="grow">
        <JobProgress job={job} label="Music analysis" />
      </div>
      {etaMin != null && <span className="job-eta">{`${minutesText(etaMin)} left`}</span>}
    </div>
  );
}

const dropsIn = (a: AnalysisData, start: number, end: number) => a.drops.filter((d) => d.t >= start - EPS && d.t < end - EPS);
const dropCounts = (drops: EffectiveDrop[]) => {
  const n = drops.filter((d) => d.visible).length;
  return `${plural(n, "drop")} · ${drops.length - n} possible`;
};
const barsText = (b: [number, number] | null) => (b ? `${b[0] === b[1] ? b[0] : `${b[0]}–${b[1]}`} · ${plural(b[1] - b[0] + 1, "bar")}` : "");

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
      return `${partWords(sel.part)}${s ? ` · ${songName(s.song, s.index)}` : ""}`;
    }
    case "range":
      return `${sel.parts.length} sections selected`;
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
      <Brief
        span={fmtShort(d.t)}
        rows={[["Time", mono(fmtTime(d.t))], ["Bar", String(d.bar)], ...(d.visible && beat ? [["Beat", String(beat.beat_in_bar)] as [string, ReactNode]] : [])]}
      />
      {d.visible && intensityWord(d.intensity) && <p className="t-label" title={shapeWhy(d.shape) ?? undefined}>{`Lands ${intensityWord(d.intensity)}`}</p>}
      <p title={d.visible ? provenance(d) : undefined}>
        {dropDescription(d)} {confidenceText(d)}
        {d.visible && <span className="sr-only"> {provenance(d)}</span>}
      </p>
      {!d.visible && (
        <p className="t-label" title={COPY.possibleConsequenceLong}>
          {COPY.possibleConsequence}
          <span className="sr-only"> {COPY.possibleConsequenceLong}</span>
        </p>
      )}
      {reasons.length > 0 && (
        <ul className="reasons">
          {reasons.map((r) => (
            <Note as="li" key={r.text} level={r.level === "info" ? "info" : "warn"}>
              {r.text}
            </Note>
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
      const bars = barsIn(a.grid, s.start, s.end);
      const tempo = songBpmText(a.grid, s);
      const drops = dropsIn(a, s.start, s.end);
      return (
        <Brief
          span={shortRange(s.start, s.end)}
          rows={[
            ["Range", mono(fmtRange(s.start, s.end))],
            ...(bars ? [["Bars", bars.join("–")] as [string, ReactNode]] : []),
            ...(tempo ? [["Tempo", tempo] as [string, ReactNode]] : []),
            ...(s.key ? [["Key", songKeyTitle(s) ?? s.key] as [string, ReactNode]] : []),
            ["Drops", dropCounts(drops)],
          ]}
        />
      );
    }
    case "boundary": {
      const bar = barsIn(a.grid, sel.t, a.songs[sel.index].end)?.[0];
      return (
        <Brief
          span={fmtShort(sel.t)}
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
        <Brief
          span={shortRange(p.start, p.end)}
          rows={[
            ...(p.name ? [["Type", partWords({ kind: p.kind, name: null })] as [string, ReactNode]] : []),
            ["Range", mono(fmtRange(p.start, p.end))],
            ...(bars ? [["Bars", barsText(bars)] as [string, ReactNode]] : []),
            ...(energy ? [["Energy", energy[0].toUpperCase() + energy.slice(1)] as [string, ReactNode]] : []),
          ]}
        />
      );
    }
    case "range": {
      const bars = barsIn(a.grid, sel.start, sel.end);
      return (
        <Brief
          span={shortRange(sel.start, sel.end)}
          rows={[
            ["Range", mono(fmtRange(sel.start, sel.end))],
            ...(bars ? [["Bars", barsText(bars)] as [string, ReactNode]] : []),
          ]}
        />
      );
    }
    case "unsure":
    case "contested": {
      const [s, e] = sel.span;
      const n = ((b) => (b ? b[1] - b[0] + 1 : 0))(barsIn(a.grid, s, e));
      const long = sel.kind === "unsure" ? COPY.beatUnsureLong : COPY.barStartUnsureLong;
      return (
        <>
          <Brief
            span={`${shortRange(s, e)}${sel.kind === "contested" ? ` · ${plural(n, "bar")}` : ""}`}
            rows={[["Range", mono(fmtRange(s, e))], ...(sel.kind === "contested" ? [["Bars", plural(n, "bar")] as [string, ReactNode]] : [])]}
          />
          <p title={long}>
            {sel.kind === "unsure" ? COPY.beatUnsure : COPY.barStartUnsure}
            <span className="sr-only"> {long}</span>
          </p>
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
      <div className="group">
        <p title={`${a.drops.length - visible} possible drops`}>
          {`${plural(a.songs.length, "song")} · ${plural(visible, "drop")}`}
          <span className="sr-only">{` · ${a.drops.length - visible} possible`}</span>
        </p>
        {bpm && <p className="t-label">{bpm}</p>}
      </div>
      {visible === 0 && (
        <p className="t-label" title={COPY.noDropsLong}>
          {COPY.noDrops}
          <span className="sr-only"> {COPY.noDropsLong}</span>
        </p>
      )}
      {a.songs.length === 1 && !(a.song_maybes ?? []).length && !a.tracklist_note && (
        <p className="t-label" title={COPY.oneSongLong}>
          {COPY.oneSong}
          <span className="sr-only"> {COPY.oneSongLong}</span>
        </p>
      )}
      {a.tracklist_note && <Note>{a.tracklist_note}</Note>}
      <Rows first={a.song_maybes?.length ? "Possible new songs" : "To check"}>
        <SongMaybes a={a} act={songMaybe} />
        {items.length > 0 && (
          <Section title="To check" value={items.length}>
            <ul className="row-list check-rows" aria-label="To check">
              {items.slice(0, CHECK_ROWS).map((c) => (
                <li key={`${c.kind}${c.t}`}>
                  <button type="button" className="check-row" onClick={() => go(c)}>
                    <StatusDot kind="review" />
                    <span className="clamp">{c.label}</span>
                  </button>
                </li>
              ))}
            </ul>
            {onCheckNext && (
              <>
                {items.length > CHECK_ROWS && <p className="t-caption">{`${items.length - CHECK_ROWS} more after these`}</p>}
                <Button onClick={onCheckNext}>Check next</Button>
              </>
            )}
          </Section>
        )}
      </Rows>
      {unsure && (
        <p className="reason info">
          <span className="hatch-swatch" aria-hidden="true" />
          {unsure}
        </p>
      )}
      {edits > 0 && (
        <Row label="Your edits">
          <span className="t-data">{edits}</span>
          {editsAction}
        </Row>
      )}
      {orphans.length > 0 && (
        <details className="reason-why orphans">
          <summary>
            <Icon name="info" />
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
      <Footer a={a} />
    </>
  );
}

/** "Analyzed 19 Nov, 06:58" (how long it took is the tooltip). */
function Footer({ a }: { a: AnalysisData }) {
  const full = analysedFooter(a.created_at, a.timings);
  return (
    <p className="t-caption side-footer" title={full}>
      {full.replace(/ · took .*$/, "")}
    </p>
  );
}

/**
 * The panel shows an accent of its own: Re-run analysis (cancelled, or stale with no job running) or Make it a drop
 * (a possible drop selected). The strip above then holds its accent back (one per state).
 */
export function sidePrimary(state: MapState, job: Job | null, selection: Resolved | null): boolean {
  if (state.loadFailed) return false;
  if (state.phase === "idle" || (state.phase === "stale" && !(state.live && job))) return true;
  return !!state.data && selection?.kind === "possible";
}

/** The docked panel beside the timeline: summary and To check, or the selected item's facts; analysis states. */
function TimelineSide(props: Props) {
  const { state, selection, onSelect, onCheckNext, onRerun, onReload, rerunBlocked, rerunError, job, etaMin, renderActions, editsAction, headerMenu, partExtras, onBack, onClose, songMaybe, quiet } = props;
  const a = state.data;
  const sel = a ? selection : null;
  // the disabled reason is plain text beside the control, never only a tooltip
  const rerunBtn = (label: string, primary = false) => (
    <div className="group">
      <Button variant={primary && !quiet ? "primary" : "secondary"} disabled={!!rerunBlocked} onClick={onRerun}>
        {label}
      </Button>
      {rerunBlocked && <p className="t-caption disabled-reason">{rerunBlocked}</p>}
    </div>
  );

  let status: ReactNode = null;
  if (state.loadFailed) {
    status = (
      <div className="notice error">
        <p className="grow">{COPY.loadFailed}</p>
        <Button onClick={onReload}>
          Try again
        </Button>
      </div>
    );
  } else if (state.phase === "idle") {
    status = (
      <div className="group">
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
      <div className="group">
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
        <Footer a={a} />
      </>
    );
  else if (a && sel)
    body = (
      <>
        <ItemBody a={a} sel={sel} />
        {sel.kind === "part" ? (
          <Rows first="Type" storageKey="boothsync:section:row">
            {renderActions?.(sel)}
            {partExtras?.(sel.part)}
          </Rows>
        ) : (
          renderActions && <div className="sections">{renderActions(sel)}</div>
        )}
      </>
    );
  else if (a) body = <Summary a={a} onSelect={onSelect} onCheckNext={state.dim ? null : onCheckNext} editsAction={editsAction} songMaybe={state.dim || state.readOnly ? null : songMaybe} />;

  return (
    <Panel className="tl-side edit-panel" title={title(a, sel)} label="Song map details" icon="songMap" actions={headerMenu} onClose={sel ? onClose : undefined}>
      {onBack && (
        <Button variant="ghost" size="sm" className="panel-back" onClick={onBack}>
          <Icon name="chevronLeft" />
          Back to Drops
        </Button>
      )}
      {status}
      {rerunError && (
        <p className="field-error" role="alert">
          {rerunError}
        </p>
      )}
      {/* an out-of-date map reads at the disabled 45%, like the strip */}
      {body && <div className={`side-body sections${state.dim ? " dim" : ""}`}>{body}</div>}
    </Panel>
  );
}

export default memo(TimelineSide);
