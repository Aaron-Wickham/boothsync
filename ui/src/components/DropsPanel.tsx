import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AnalysisData, EffectiveDrop } from "../api/types";
import { dropsProgress, dropStatus, foundList, likelihood, LIKELY, maybeList, UNLIKELY, nextIndex, type DropsProgress } from "../lib/dropsWalk";
import { useHelpTour } from "../lib/help";
import { beatPeriod, COPY, fmtShort, songAt, songName, type MapState, type Resolved, type SelectFn } from "../lib/songMap";
import { edits, stepDownbeat, type Edit } from "../lib/songMapEdit";
import { Button, IconButton } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Tour, useTour, type TourStep } from "../ui/Tour";

/** Watch every drop: plays each from 2 bars before (playFrom's pre-roll) to this many bars after. */
const WATCH_AFTER = 4;
const EPS = 1e-6;

/** The map can be walked: an analysis with beats that is not out of date. */
export const dropsUsable = (s: MapState): s is MapState & { data: AnalysisData } => !!s.data && !s.noBeats && !s.dim;

/** An analysis with no drops and no maybes: nothing to go through, only Missed one?. */
export const noDropsFound = (p: DropsProgress | null) => !!p && p.found === 0 && p.maybe === 0;

/** The Drops strip's title. */
export const dropsStripTitle = (p: DropsProgress | null) =>
  !p
    ? "Analysing the music"
    : noDropsFound(p)
      ? "No drops found"
      : `${p.confirmed} of ${p.found} drops confirmed${p.maybeLeft ? ` · ${p.maybeLeft} ${p.maybeLeft === 1 ? "maybe" : "maybes"} to check` : ""}`;

/** The Drops strip's counts line. */
export const dropsStripBody = (p: DropsProgress | null) =>
  !p
    ? "The drops show here once the music is analysed."
    : noDropsFound(p)
      ? "Missed any? Add your own."
      : `Found: ${p.confirmed} of ${p.found} confirmed · Maybe: ${p.maybeLeft} of ${p.maybe} left to check · Missed any? Add your own.`;

/** Shown under the panel's actions while the engine is away (the map is read-only). */
export const DROPS_ENGINE_WAIT = "Reconnecting to the engine…";

/** The Drops tour: shown once on a first visit, replayed from Help → Show the Drops tour. */
export const DROPS_TOUR: TourStep[] = [
  { target: ".drops-cards", title: "Every drop, one card each", body: "Y keeps a drop, N drops it, ⌥← ⌥→ moves it a bar." },
  { target: ".drops-play", title: "Play through", body: "Hear each drop in turn and answer as it plays." },
  { target: ".drops-mark", title: "Missed one?", body: "Press D the moment a drop hits that MultiCut didn't mark." },
  { target: ".drops-strip", title: "When every drop is set", body: "Continue to Cuts. The cuts and Motion follow your drops." },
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
   * The screen's key handler calls this first (after its own top-layer and typing checks): Y, N on
   * Maybe, D (on Maybe = Y; elsewhere a drop at the playhead, confirmed) and ⌥[ ⌥] (the Maybe
   * list, strongest first, like ‹ ›). True when handled.
   */
  keyRef: { current: ((e: KeyboardEvent) => boolean) | null };
  /** speak through the song map's live region */
  announce: (text: string) => void;
  /** the screen's undo (⌘Z): offered in the note after a drop is removed */
  onUndo?: () => void;
}

/** How long the "Drop at … removed · Undo" note stays (it also goes on the next answer or on Undo). */
const REMOVED_NOTE_MS = 6000;

const indexAt = (list: EffectiveDrop[], t: number | null) => (t === null ? -1 : list.findIndex((d) => Math.abs(d.t - t) < EPS));

/** Analysis states, in place of the tabs. */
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

type Item = { d: EffectiveDrop; kind: "found" | "maybe" };

/** A card needs the DJ: a found drop not confirmed, or a maybe not answered. */
const open = (it: Item) => (it.kind === "found" ? !it.d.confirmed : true);

function DropsPanel(props: Props) {
  const { projectId, state, resolved, select, edit, playFrom, now, hereT, playing, onToggle, clearSelection, keyRef } = props;
  const usable = dropsUsable(state);
  // engine lost: the map can't be changed; hearing and moving the playhead still work
  const locked = state.readOnly;
  const a = usable ? state.data : null;
  const found = useMemo(() => (a ? foundList(a) : []), [a]);
  const maybes = useMemo(() => (a ? maybeList(a) : []), [a]);
  const progress = useMemo(() => (a ? dropsProgress(a) : null), [a]);
  // one list in time order: the drops, and the maybes between them
  const items = useMemo<Item[]>(
    () => [...found.map((d) => ({ d, kind: "found" as const })), ...maybes.map((d) => ({ d, kind: "maybe" as const }))].sort((x, y) => x.d.t - y.d.t),
    [found, maybes],
  );

  // the card shown open: the drop or maybe selected on the timeline, else the last one picked, else the first that needs you
  const [pickedT, setPickedT] = useState<number | null>(null);
  const selT = resolved && (resolved.kind === "drop" || resolved.kind === "possible") ? resolved.drop.t : null;
  let ci = indexAt(items.map((i) => i.d), selT);
  if (ci < 0) ci = indexAt(items.map((i) => i.d), pickedT);
  if (ci < 0) ci = Math.max(0, items.findIndex(open));
  const cur: Item | undefined = items[ci];

  // the open card stays in view as Play through (or Y / N) moves down the list
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current?.querySelector(".drop-card.on")?.scrollIntoView?.({ block: "nearest" });
  }, [ci]);

  const pick = useCallback(
    (it: Item) => {
      setPickedT(it.d.t);
      select({ kind: it.kind === "found" ? "drop" : "possible", t: it.d.t }, it.d.t);
    },
    [select],
  );
  /** after an answer: the next card that still needs you (after this one, wrapping); none left clears the selection */
  const advance = (from: number) => {
    for (let k = 1; k < items.length; k++) {
      const j = (from + k) % items.length;
      if (open(items[j])) return pick(items[j]);
    }
    clearSelection();
  };

  // ---- Play through: each card from 2 bars before to WATCH_AFTER bars after, back to back ----
  const [watching, setWatching] = useState(false);
  const watchRef = useRef({ items, ci, playing, now, playFrom, pick, period: 0.5, announce: props.announce });
  watchRef.current = { items, ci, playing, now, playFrom, pick, period: a ? beatPeriod(a.grid) : 0.5, announce: props.announce };
  const startWatch = () => {
    if (!items.length) return;
    const first = cur ?? items[0];
    pick(first);
    playFrom(first.d.t);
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
      const it = w.items[w.ci];
      if (!it || w.now() < it.d.t + WATCH_AFTER * 4 * w.period) return;
      const next = w.items[w.ci + 1];
      if (!next) {
        setWatching(false);
        return w.announce(`Played all ${w.items.length} drops.`);
      }
      w.pick(next);
      w.playFrom(next.d.t);
    }, 200);
    return () => window.clearInterval(id);
  }, [watching]);

  // ---- the note after a drop is removed, with Undo (Keep stays quiet) ----
  const [removed, setRemoved] = useState<string | null>(null);
  const removedTimer = useRef(0);
  const clearRemoved = () => {
    window.clearTimeout(removedTimer.current);
    setRemoved(null);
  };
  const noteRemoved = (text: string) => {
    window.clearTimeout(removedTimer.current);
    setRemoved(text);
    removedTimer.current = window.setTimeout(() => setRemoved(null), REMOVED_NOTE_MS);
  };
  useEffect(() => () => window.clearTimeout(removedTimer.current), []);

  // ---- answers (also the keys: Y keep, N not a drop, ⌥← ⌥→ a bar, D a drop at the playhead) ----
  const snap = a && cur?.kind === "found" && cur.d.off_downbeat ? edits.snapConfirm(a, cur.d) : null;
  const cantKeep = cur?.kind === "found" && !!cur.d.off_downbeat && !snap;
  const keep = () => {
    if (!a || !cur || locked || cantKeep) return;
    clearRemoved();
    if (cur.kind === "maybe") edit({ ...edits.promoteConfirmed(a, cur.d), select: undefined });
    else if (snap) edit(snap);
    else if (!cur.d.confirmed) edit({ ...edits.confirmDrop(a, cur.d), select: undefined });
    if (!watching) advance(ci);
  };
  const notDrop = () => {
    if (!a || !cur || locked) return;
    edit(cur.kind === "maybe" ? edits.dismiss(a, cur.d) : edits.removeDrop(a, cur.d));
    noteRemoved(cur.kind === "maybe" ? `${fmtShort(cur.d.t)}: not a drop` : `Drop at ${fmtShort(cur.d.t)} removed`);
    if (!watching) advance(ci);
  };
  const move = (dir: 1 | -1) => {
    if (!a || !cur || cur.kind !== "found" || locked) return;
    clearRemoved();
    const to = stepDownbeat(a.grid, cur.d.t, dir);
    if (to) {
      setPickedT(to.t);
      edit(edits.moveDrop(a, cur.d, to));
    }
  };
  // on the Drops step a drop you add is one you heard: added with its time confirmed, one step
  const dropHere = () => {
    if (!a || locked) return;
    clearRemoved();
    const e = edits.addConfirmed(a, now());
    if (e) edit(e);
  };
  const step = (dir: 1 | -1) => {
    if (items.length) pick(items[nextIndex(items, ci, dir)]);
  };
  const keyActs = useRef({ keep, notDrop, move, dropHere, step, announce: props.announce, usable, locked, has: !!cur });
  keyActs.current = { keep, notDrop, move, dropHere, step, announce: props.announce, usable, locked, has: !!cur };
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
      else if (e.code === "KeyY") k.keep();
      else if (e.code === "KeyN") k.notDrop();
      else k.dropHere();
      return true;
    };
    return () => {
      keyRef.current = null;
    };
  }, [keyRef]);

  const missedHeadId = useId();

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

  const likely = maybes.filter((d) => (d.score ?? 0) >= LIKELY);
  const unlikely = maybes.filter((d) => d.score !== undefined && d.score < UNLIKELY);
  const menu: MenuItem[] = [
    ...(likely.length > 1 ? [{ label: `Make the ${likely.length} likely maybes drops`, disabled: locked, onSelect: () => { edit(edits.promoteMany(a, likely)); clearSelection(); } }] : []),
    ...(unlikely.length > 1 ? [{ label: `Mark the ${unlikely.length} unlikely maybes not drops`, disabled: locked, onSelect: () => { edit(edits.dismissMany(a, unlikely)); clearSelection(); } }] : []),
    { label: "Song map summary", onSelect: props.onSummary, divider: likely.length > 1 || unlikely.length > 1 },
  ];
  const missed = a.missed ?? [];
  const songOf = (t: number) => {
    const s = songAt(a, t);
    return s ? songName(s.song, s.index) : "";
  };

  return (
    <section className="tl-side panel drops-panel" aria-label="Drops">
      <div className="panel-head drops-head">
        <h2 className="side-title">Drops</h2>
        <span className="muted">{found.length}</span>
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
        {removed && (
          <div className="drops-undo row" role="status">
            <span className="grow">{removed}</span>
            {props.onUndo && (
              <button
                type="button"
                className="btn ghost sm"
                title="Undo (⌘Z)"
                aria-label="Undo the removal"
                onClick={() => {
                  clearRemoved();
                  props.onUndo?.();
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
        <ul ref={listRef} className="drops-cards" aria-label="Drops and maybes">
          {items.map((it, i) => {
            const on = i === ci;
            const song = songOf(it.d.t);
            const status = it.kind === "maybe" ? "Maybe" : dropStatus(it.d);
            return (
              <li key={`${it.kind}-${it.d.t}`} className={`drop-card${on ? " on" : ""}${it.kind === "maybe" ? " maybe" : ""}`}>
                <button
                  type="button"
                  className="drop-card-main"
                  aria-current={on ? "true" : undefined}
                  aria-label={`${it.kind === "maybe" ? "Maybe" : "Drop"} at ${fmtShort(it.d.t)}${song ? `, ${song}` : ""}, ${status}`}
                  onClick={() => {
                    pick(it);
                    playFrom(it.d.t);
                  }}
                >
                  <DropFrame projectId={projectId} t={it.d.t} />
                  <span className="drop-card-text">
                    <span className="mono muted">{fmtShort(it.d.t)}</span>
                    <span className="drop-card-song" title={song || undefined}>{song || (it.kind === "maybe" ? "Maybe" : "Drop")}</span>
                  </span>
                  <span className={`drop-card-mark ${status === "Confirmed" ? "ok" : status === "Maybe" ? "maybe" : "check"}`} title={status === "Maybe" ? likelihood(it.d) ?? "Maybe a drop" : status}>
                    {status === "Confirmed" ? "✓" : status === "Maybe" ? "?" : "•"}
                  </span>
                </button>
                {on && (
                  <div className="drop-card-acts" role="group" aria-label={`Answer the ${it.kind === "maybe" ? "maybe" : "drop"} at ${fmtShort(it.d.t)}`}>
                    {cantKeep ? (
                      <span className="muted">Off the beat: move it a bar first</span>
                    ) : (
                      <Button
                        size="sm"
                        // the step's one amber while a card needs an answer (the strip's Continue is plain until every drop is set)
                        variant={open(it) ? "primary" : "secondary"}
                        disabled={locked || (it.kind === "found" && it.d.confirmed && !snap)}
                        onClick={keep}
                      >
                        {it.kind === "found" && it.d.confirmed ? "✓ Kept" : "Keep"} <KeyHint keys="Y" />
                      </Button>
                    )}
                    <Button size="sm" disabled={locked} onClick={notDrop}>
                      Not a drop <KeyHint keys="N" />
                    </Button>
                    {it.kind === "found" && (
                      <span className="drop-move" role="group" aria-label="Move a bar">
                        <IconButton label="1 bar earlier" disabled={locked} onClick={() => move(-1)}>
                          ◀
                        </IconButton>
                        <span className="muted">bar</span>
                        <IconButton label="1 bar later" disabled={locked} onClick={() => move(1)}>
                          ▶
                        </IconButton>
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {missed.length > 0 && (
          <div className="stack-tight">
            <h3 id={missedHeadId} className="side-sub" title="The bass gets big here with no drop marked">
              Bass jumps, no drop
            </h3>
            <ul className="rows drops-list" aria-labelledby={missedHeadId}>
              {missed.map((m) => (
                <li key={m.t}>
                  <button type="button" className="drops-row" onClick={() => playFrom(m.t)}>
                    <span className="mono">{fmtShort(m.t)}</span>
                    <span className="muted grow">{songOf(m.t) || "Bass jumps"}</span>
                    <span aria-hidden="true">▶</span>
                  </button>
                </li>
              ))}
            </ul>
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
