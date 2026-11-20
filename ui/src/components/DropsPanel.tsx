import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AnalysisData, EffectiveDrop } from "../api/types";
import { dropsProgress, foundList, likelihood, LIKELY, nextIndex, suggestionList, type DropsProgress } from "../lib/dropsWalk";
import { useHelpTour } from "../lib/help";
import { beatPeriod, COPY, fmtShort, songAt, songName, type MapState, type Resolved, type SelectFn } from "../lib/songMap";
import { edits, stepDownbeat, type Edit } from "../lib/songMapEdit";
import { Button, IconButton } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { useToast } from "../ui/Toast";
import { Tour, useTour, type TourStep } from "../ui/Tour";

/** Watch every drop: plays each from 2 bars before (playFrom's pre-roll) to this many bars after. */
const WATCH_AFTER = 4;
const EPS = 1e-6;
/** Suggestions shown before "+N more". */
const SUGGESTIONS_SHOWN = 5;

/** The map can be walked: an analysis with beats that is not out of date. */
export const dropsUsable = (s: MapState): s is MapState & { data: AnalysisData } => !!s.data && !s.noBeats && !s.dim;

/** An analysis with no drops: nothing to answer, only the suggestions and Mark drop. */
export const noDropsFound = (p: DropsProgress | null) => !!p && p.found === 0;

/** The Drops strip's title: one count, the same as the step's badge and the song map's "to check". */
export const dropsStripTitle = (p: DropsProgress | null) =>
  !p ? "Analysing the music" : noDropsFound(p) ? "No drops found" : p.done ? `All ${p.found} drops checked` : `${p.confirmed} of ${p.found} drops checked`;

/** The Drops strip's line under the title. */
export const dropsStripBody = (p: DropsProgress | null) =>
  !p
    ? "The drops show here once the music is analysed."
    : noDropsFound(p) || p.done
      ? "Missed any? See the suggestions, or press D as a drop hits."
      : "Is each one a drop? Yes keeps it, No removes it.";

/** Shown under the panel's actions while the engine is away (the map is read-only). */
export const DROPS_ENGINE_WAIT = "Reconnecting to the engine…";

/** The Drops tour: shown once on a first visit, replayed from Help → Show the Drops tour. */
export const DROPS_TOUR: TourStep[] = [
  { target: ".drops-cards", title: "Is it a drop?", body: "Y: yes, keep it. N: no, remove it. ⌥← ⌥→ moves it a bar." },
  { target: ".drops-play", title: "Play through", body: "Hear each drop in turn and answer as it plays." },
  { target: ".drops-mark", title: "Missed one?", body: "Once every drop is checked, suggestions show here. Or press D as a drop hits." },
  { target: ".drops-strip", title: "When every drop is checked", body: "Continue to Cuts. The cuts and Motion follow your drops." },
];

/** Mounted on the Drops step only: opens once (when the tabs are on screen) and sits in the Help menu. */
export function DropsTour({ ready }: { ready: boolean }) {
  const tour = useTour("drops", ready);
  useHelpTour("Show the Drops tour", tour.start);
  return <Tour id="drops" steps={DROPS_TOUR} open={tour.open} onClose={tour.close} focusOnOpen={tour.focusOnOpen} />;
}

interface Props {
  projectId: string;
  state: MapState;
  /** the song map's selection, resolved: a drop or possible drop selected on the timeline is the one shown */
  resolved: Resolved | null;
  select: SelectFn;
  edit: (e: Edit) => void;
  /** seek to 2 bars before `t` and play (A) */
  playFrom: (t: number) => void;
  seekTo: (t: number) => void;
  /** the playhead now (read at click time) */
  now: () => number;
  /** the bar nearest the playhead (Drop here), null without beats */
  hereT: number | null;
  playing: boolean;
  onToggle: () => void;
  onRerun: () => void;
  onReload: () => void;
  rerunBlocked: string | null;
  /** clear the song map's selection (Missed one? opens with no possible drop selected) */
  clearSelection: () => void;
  /** show today's song map summary (To check, Your edits, orphans) in this slot */
  onSummary: () => void;
  /**
   * The screen's key handler calls this first (after its own top-layer and typing checks): Y (yes,
   * keep it), N (no, remove it), D (a drop at the playhead, confirmed), ⌥← ⌥→ (move it a bar) and
   * ⌥[ ⌥] (the previous / next drop). True when handled.
   */
  keyRef: { current: ((e: KeyboardEvent) => boolean) | null };
  /** speak through the song map's live region */
  announce: (text: string) => void;
  /** the screen's undo (⌘Z): offered in the toast after a drop is removed */
  onUndo?: () => void;
}

/** Analysis states, in place of the list. */
function StateView({ state, onRerun, onReload, rerunBlocked }: Pick<Props, "state" | "onRerun" | "onReload" | "rerunBlocked">) {
  const retry = (onClick: () => void, blocked: string | null = null) => (
    <div className="stack-tight">
      <Button variant="primary" disabled={!!blocked} onClick={onClick}>
        Try again
      </Button>
      {blocked && <p className="muted disabled-reason">{blocked}</p>}
    </div>
  );
  if (state.loadFailed) return <>{<p>{COPY.loadFailed}</p>}{retry(onReload)}</>;
  if (state.data && state.noBeats) return <p>{COPY.noBeats}</p>;
  switch (state.phase) {
    case "loading":
      return <p className="muted">Loading the music analysis…</p>;
    case "unset":
      return <p className="muted">{COPY.noMaster}</p>;
    case "offline":
      return <p className="muted">{COPY.offline}</p>;
    case "queued":
      return <p className="muted">{COPY.queued}</p>;
    case "running":
      return <p>{`Analysing the music… ${state.pct ?? 0}%`}</p>;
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
          {state.live ? <p className="muted">{`Analysing the new master… ${state.pct ?? 0}%`}</p> : retry(onRerun, rerunBlocked)}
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
      return <p className="muted">Loading the music analysis…</p>;
  }
}

const indexAt = (list: EffectiveDrop[], t: number | null) => (t === null ? -1 : list.findIndex((d) => Math.abs(d.t - t) < EPS));

/** A suggestion: a possible drop (a maybe, or one a track's file passed over), or a bass jump with no drop marked. */
type Suggestion = { t: number; what: string; drop: EffectiveDrop | null };

/**
 * The Drops step: first every drop MultiCut found gets a yes (kept, confirmed) or a no (removed);
 * then, with all of them checked, the suggestions to add any it missed, and Mark drop (D).
 */
function DropsPanel(props: Props) {
  const { projectId, state, resolved, select, edit, playFrom, now, hereT, playing, onToggle, clearSelection, keyRef } = props;
  const toast = useToast();
  const usable = dropsUsable(state);
  // engine lost: the map can't be changed; hearing and moving the playhead still work
  const locked = state.readOnly;
  const a = usable ? state.data : null;
  const items = useMemo(() => (a ? foundList(a) : []), [a]);
  const progress = useMemo(() => (a ? dropsProgress(a) : null), [a]);
  const suggestions = useMemo<Suggestion[]>(() => {
    if (!a) return [];
    const possible = suggestionList(a).map((d) => ({ t: d.t, what: likelihood(d) ?? "Maybe a drop", drop: d }));
    const jumps = (a.missed ?? []).filter((m) => !possible.some((p) => Math.abs(p.t - m.t) < 1)).map((m) => ({ t: m.t, what: "Bass jumps", drop: null }));
    return [...possible, ...jumps];
  }, [a]);

  // the card shown open: the drop selected on the timeline, else the last one picked, else the first still to answer
  const [pickedT, setPickedT] = useState<number | null>(null);
  const selT = resolved && resolved.kind === "drop" ? resolved.drop.t : null;
  let ci = indexAt(items, selT);
  if (ci < 0) ci = indexAt(items, pickedT);
  if (ci < 0) ci = items.findIndex((d) => !d.confirmed);
  const cur: EffectiveDrop | undefined = ci >= 0 ? items[ci] : undefined;

  // the open card stays in view as Play through (or Y / N) moves down the list
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current?.querySelector(".drop-card.on")?.scrollIntoView?.({ block: "nearest" });
  }, [ci]);

  const pick = useCallback(
    (d: EffectiveDrop) => {
      setPickedT(d.t);
      select({ kind: "drop", t: d.t }, d.t);
    },
    [select],
  );
  /** after an answer: the next drop still to answer (after this one, wrapping); none left clears the selection */
  const advance = (from: number) => {
    for (let k = 1; k < items.length; k++) {
      const j = (from + k) % items.length;
      if (!items[j].confirmed) return pick(items[j]);
    }
    setPickedT(null);
    clearSelection();
  };

  // ---- Play through: each drop from 2 bars before to WATCH_AFTER bars after, back to back ----
  const [watching, setWatching] = useState(false);
  const watchRef = useRef({ items, ci, playing, now, playFrom, pick, period: 0.5, announce: props.announce });
  watchRef.current = { items, ci, playing, now, playFrom, pick, period: a ? beatPeriod(a.grid) : 0.5, announce: props.announce };
  const startWatch = () => {
    if (!items.length) return;
    const first = cur ?? items[0];
    pick(first);
    playFrom(first.t);
    setWatching(true);
  };
  const stopWatch = () => {
    setWatching(false);
    if (playing) onToggle();
  };
  useEffect(() => {
    if (!watching) return;
    let started = false;
    const id = window.setInterval(() => {
      const w = watchRef.current;
      if (w.playing) started = true;
      else if (started) return setWatching(false); // paused by hand: the play-through ends there
      const d = w.items[w.ci];
      if (!d || w.now() < d.t + WATCH_AFTER * 4 * w.period) return;
      const next = w.items[w.ci + 1];
      if (!next) {
        setWatching(false);
        return w.announce(`Played all ${w.items.length} drops.`);
      }
      w.pick(next);
      w.playFrom(next.t);
    }, 200);
    return () => window.clearInterval(id);
  }, [watching]);

  // ---- answers (also the keys: Y yes, N no, ⌥← ⌥→ a bar, D a drop at the playhead) ----
  const snap = a && cur?.off_downbeat ? edits.snapConfirm(a, cur) : null;
  const cantKeep = !!cur?.off_downbeat && !snap;
  const yes = () => {
    if (!a || !cur || locked || cantKeep) return;
    if (snap) edit(snap);
    else if (!cur.confirmed) edit({ ...edits.confirmDrop(a, cur), select: undefined });
    if (!watching) advance(ci);
  };
  const no = () => {
    if (!a || !cur || locked) return;
    const at = cur.t;
    edit({ ...edits.removeDrop(a, cur), select: undefined });
    toast(`Drop at ${fmtShort(at)} removed`, props.onUndo ? { action: { label: "Undo", onClick: props.onUndo } } : undefined);
    if (!watching) advance(ci);
  };
  const move = (dir: 1 | -1) => {
    if (!a || !cur || locked) return;
    const to = stepDownbeat(a.grid, cur.t, dir);
    if (to) {
      setPickedT(to.t);
      edit(edits.moveDrop(a, cur, to));
    }
  };
  // a drop you add is one you heard: added with its time confirmed, one step
  const dropHere = () => {
    if (!a || locked) return;
    const e = edits.addConfirmed(a, now());
    if (e) edit(e);
  };
  const add = (sg: Suggestion) => {
    if (!a || locked) return;
    const e = sg.drop ? edits.promoteConfirmed(a, sg.drop) : edits.addConfirmed(a, sg.t);
    if (e) edit({ ...e, select: undefined });
  };
  const step = (dir: 1 | -1) => {
    if (items.length) pick(items[ci < 0 ? 0 : nextIndex(items, ci, dir)]);
  };
  const keyActs = useRef({ yes, no, move, dropHere, step, announce: props.announce, usable, locked, has: !!cur });
  keyActs.current = { yes, no, move, dropHere, step, announce: props.announce, usable, locked, has: !!cur };
  useEffect(() => {
    keyRef.current = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return false;
      const k = keyActs.current;
      if (!k.usable) return false;
      if (e.altKey) {
        let act: (() => void) | null = null;
        if (e.code === "BracketLeft" || e.code === "BracketRight") act = () => k.step(e.code === "BracketRight" ? 1 : -1);
        else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && k.has) act = () => (k.locked ? k.announce(DROPS_ENGINE_WAIT) : k.move(e.key === "ArrowRight" ? 1 : -1));
        if (!act) return false;
        e.preventDefault();
        if (!e.repeat) act();
        return true;
      }
      const ours = (e.code === "KeyY" || e.code === "KeyN") && k.has ? true : e.code === "KeyD";
      if (!ours) return false;
      e.preventDefault();
      if (e.repeat) return true;
      // engine lost: Y, N and D change nothing, and say why
      if (k.locked) k.announce(DROPS_ENGINE_WAIT);
      else if (e.code === "KeyY") k.yes();
      else if (e.code === "KeyN") k.no();
      else k.dropHere();
      return true;
    };
    return () => {
      keyRef.current = null;
    };
  }, [keyRef]);

  const suggestHeadId = useId();
  const [allSuggestions, setAllSuggestions] = useState(false);

  if (!a || !progress)
    return (
      <section className="tl-side panel drops-panel" aria-label="Drops">
        <div className="panel-head">
          <h2 className="grow side-title">Drops</h2>
        </div>
        <div className="panel-body stack">
          <StateView state={state} onRerun={props.onRerun} onReload={props.onReload} rerunBlocked={props.rerunBlocked} />
        </div>
      </section>
    );

  const likely = suggestions.filter((sg) => sg.drop && (sg.drop.score ?? 0) >= LIKELY).map((sg) => sg.drop!);
  const menu: MenuItem[] = [
    ...(progress.done && likely.length > 1
      ? [{ label: `Add the ${likely.length} likely suggestions`, disabled: locked, onSelect: () => { edit(edits.promoteMany(a, likely)); clearSelection(); } }]
      : []),
    { label: "Song map summary", onSelect: props.onSummary, divider: progress.done && likely.length > 1 },
  ];
  const songOf = (t: number) => {
    const s = songAt(a, t);
    return s ? songName(s.song, s.index) : "";
  };
  const shownSuggestions = allSuggestions ? suggestions : suggestions.slice(0, SUGGESTIONS_SHOWN);
  const pct = progress.found ? Math.round((progress.confirmed / progress.found) * 100) : 100;

  return (
    <section className="tl-side panel drops-panel" aria-label="Drops">
      <div className="panel-head drops-head">
        <h2 className="side-title">Drops</h2>
        <span className="grow" />
        {items.length > 1 &&
          (watching ? (
            <Button size="sm" className="drops-play" onClick={stopWatch}>
              ■ Stop
            </Button>
          ) : (
            <Button size="sm" className="drops-play" title="Plays each one from 2 bars before to 4 after, one after another" onClick={startWatch}>
              ▶ Play through
            </Button>
          ))}
        <MenuButton label="Drops actions" trigger="⋯" triggerClass="btn ghost" items={menu} />
      </div>
      {progress.found > 0 && (
        <div className="drops-status">
          {!progress.done && (
            <div className="drops-progress" role="progressbar" aria-label="Drops checked" aria-valuemin={0} aria-valuemax={progress.found} aria-valuenow={progress.confirmed}>
              <span style={{ width: `${pct}%` }} />
            </div>
          )}
          <span className={progress.done ? "drops-count done" : "muted drops-count"}>
            {progress.done ? `✓ All ${progress.found} checked` : `${progress.confirmed} of ${progress.found} checked`}
          </span>
        </div>
      )}
      <div className="panel-body stack drops-body">
        {/* a re-run of this master failed: this map is still the answer; offer the re-run, plainly */}
        {state.failure && (
          <div className="notice error">
            <p className="grow">{state.failure.text}</p>
            <Button disabled={!!props.rerunBlocked} onClick={props.onRerun}>
              Try again
            </Button>
          </div>
        )}
        {!items.length && <p className="muted">{COPY.noDrops}</p>}
        <ul ref={listRef} className="drops-cards" aria-label="Drops">
          {items.map((d, i) => {
            const on = i === ci;
            const song = songOf(d.t);
            return (
              <li key={d.t} className={`drop-card${on ? " on" : ""}`}>
                <button
                  type="button"
                  className="drop-card-main"
                  aria-current={on ? "true" : undefined}
                  aria-label={`Drop at ${fmtShort(d.t)}${song ? `, ${song}` : ""}, ${d.confirmed ? "checked" : "not checked yet"}`}
                  onClick={() => {
                    pick(d);
                    playFrom(d.t);
                  }}
                >
                  <DropFrame projectId={projectId} t={d.t} />
                  <span className="drop-card-text">
                    <span className="mono muted">{fmtShort(d.t)}</span>
                    <span className="drop-card-song" title={song || undefined}>{song || "Drop"}</span>
                  </span>
                  <span className={`drop-card-mark ${d.confirmed ? "ok" : "check"}`} title={d.confirmed ? "Checked" : "Not checked yet"}>
                    {d.confirmed ? "✓" : "•"}
                  </span>
                </button>
                {on && (
                  <div className="drop-card-acts" role="group" aria-label={`Is the drop at ${fmtShort(d.t)} a drop?`}>
                    <span className="drop-card-q">Is this a drop?</span>
                    <span className="drop-card-answer">
                      {cantKeep ? (
                        <span className="muted">Off the beat: move it a bar first</span>
                      ) : (
                        <Button size="sm" variant={d.confirmed ? "secondary" : "primary"} disabled={locked || (d.confirmed && !snap)} onClick={yes}>
                          {d.confirmed ? "✓ Yes" : "Yes"} <KeyHint keys="Y" />
                        </Button>
                      )}
                      <Button size="sm" disabled={locked} onClick={no}>
                        No <KeyHint keys="N" />
                      </Button>
                      <span className="grow" />
                      <span className="drop-move" role="group" aria-label="Move a bar">
                        <IconButton label="1 bar earlier" disabled={locked} onClick={() => move(-1)}>
                          ◀
                        </IconButton>
                        <span className="muted">bar</span>
                        <IconButton label="1 bar later" disabled={locked} onClick={() => move(1)}>
                          ▶
                        </IconButton>
                      </span>
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {progress.done && suggestions.length > 0 && (
          <div className="stack-tight drops-suggest">
            <h3 id={suggestHeadId} className="side-sub">
              Suggestions <span className="muted">{suggestions.length}</span>
            </h3>
            <ul className="rows drops-list" aria-labelledby={suggestHeadId}>
              {shownSuggestions.map((sg) => (
                <li key={sg.t} className="drops-suggestion">
                  <IconButton label={`Hear ${fmtShort(sg.t)}`} onClick={() => playFrom(sg.t)}>
                    ▶
                  </IconButton>
                  <span className="mono">{fmtShort(sg.t)}</span>
                  <span className="muted grow" title={songOf(sg.t) || undefined}>
                    {sg.what}
                  </span>
                  <Button size="sm" disabled={locked} aria-label={`Add a drop at ${fmtShort(sg.t)}`} onClick={() => add(sg)}>
                    Add
                  </Button>
                </li>
              ))}
            </ul>
            {suggestions.length > SUGGESTIONS_SHOWN && (
              <button type="button" className="btn ghost sm" aria-expanded={allSuggestions} onClick={() => setAllSuggestions(!allSuggestions)}>
                {allSuggestions ? "Show fewer" : `+${suggestions.length - SUGGESTIONS_SHOWN} more`}
              </button>
            )}
          </div>
        )}
        {locked && <p className="muted disabled-reason">{DROPS_ENGINE_WAIT}</p>}
      </div>
      <div className="drops-foot">
        <Button className="drops-mark" disabled={locked} onClick={dropHere} title="Marks a drop at the playhead, on the nearest bar">
          {`＋ Mark drop${hereT !== null ? ` · ${fmtShort(hereT)}` : ""}`} <KeyHint keys="D" />
        </Button>
      </div>
    </section>
  );
}

/** A small frame of the set at the drop (a beat in: the room moving), from the camera the edit shows there. */
function DropFrame({ projectId, t }: { projectId: string; t: number }) {
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <span className={`drop-frame${!broken && !loaded ? " pic-loading" : ""}`} aria-hidden="true">
      {!broken && (
        <img
          src={`/api/projects/${projectId}/frame?t=${(t + 0.5).toFixed(2)}`}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
        />
      )}
    </span>
  );
}

export default memo(DropsPanel);
