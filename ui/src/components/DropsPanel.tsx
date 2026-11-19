import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { AnalysisData, EffectiveDrop } from "../api/types";
import {
  defaultTab,
  dropsProgress,
  dropStatus,
  foundList,
  likelihood,
  likelihoodWhy,
  LIKELY,
  maybeList,
  UNLIKELY,
  maybePosition,
  nextIndex,
  nextUnconfirmed,
  unsureChip,
  type DropsProgress,
  type DropsTab,
} from "../lib/dropsWalk";
import { useHelpTour } from "../lib/help";
import { beatPeriod, COPY, fmtShort, songAt, songName, type MapState, type Resolved, type SelectFn } from "../lib/songMap";
import { edits, stepDownbeat, type Edit } from "../lib/songMapEdit";
import { Button, IconButton } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { Tabs } from "../ui/Tabs";
import { Tour, useTour, type TourStep } from "../ui/Tour";

/** ◂ 8 bars / 8 bars ▸ on Missed one?. */
const SKIP_BARS = 8;
/** Watch every drop: plays each from 2 bars before (playFrom's pre-roll) to this many bars after. */
const WATCH_AFTER = 4;
const EPS = 1e-6;

const tabKey = (projectId: string) => `setcut:drops-tab:${projectId}`;
function readTab(projectId: string): DropsTab | null {
  try {
    const v = localStorage.getItem(tabKey(projectId));
    return v === "found" || v === "maybe" || v === "missed" ? v : null;
  } catch {
    return null;
  }
}
function writeTab(projectId: string, v: DropsTab) {
  try {
    localStorage.setItem(tabKey(projectId), v);
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
}

/** The map can be walked: an analysis with beats that is not out of date. */
export const dropsUsable = (s: MapState): s is MapState & { data: AnalysisData } => !!s.data && !s.noBeats && !s.dim;

/** An analysis with no drops and no maybes: nothing to go through, only Missed one?. */
export const noDropsFound = (p: DropsProgress | null) => !!p && p.found === 0 && p.maybe === 0;

/** The Drops strip's title. */
export const dropsStripTitle = (p: DropsProgress | null) =>
  noDropsFound(p) ? "No drops found." : "The cuts already follow these drops. Check them so every cut lands right.";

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
  { target: "#drops-tab-found", title: "Found", body: "The drops MultiCut found. Hear each one and say yes, or move it a bar." },
  { target: "#drops-tab-maybe", title: "Maybe", body: "MultiCut's unsure guesses, strongest first. Make it a drop, or say it isn't one." },
  { target: "#drops-tab-missed", title: "Missed one?", body: "Skip through the set and press D when a drop hits that MultiCut didn't mark." },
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
}

const songLabel = (a: AnalysisData, t: number) => {
  const s = songAt(a, t);
  return s ? songName(s.song, s.index) : "";
};
const where = (a: AnalysisData, t: number) => {
  const song = songLabel(a, t);
  return song ? `${fmtShort(t)} · ${song}` : fmtShort(t);
};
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

function Nav({ prev, next, title, of, at, onPrev, onNext }: { prev: string; next: string; title: string; of: number; at: string; onPrev: () => void; onNext: () => void }) {
  return (
    <div className="row drops-nav">
      <IconButton label={prev} variant="secondary" onClick={onPrev}>
        ‹
      </IconButton>
      <h3 className="drops-title">
        {title} <span className="muted">{`of ${of}`}</span>
      </h3>
      <span className="grow" />
      <span className="mono muted drops-at">{at}</span>
      <IconButton label={next} variant="secondary" onClick={onNext}>
        ›
      </IconButton>
    </div>
  );
}

/**
 * The Drops step's panel (Phase 4a): flip through the drops MultiCut found (confirm each), its unsure
 * guesses (Maybe: make it a drop or not) and add the ones it missed. Every change is a song map
 * edit on the one undo history.
 */
function DropsPanel(props: Props) {
  const { projectId, state, resolved, select, edit, playFrom, seekTo, now, hereT, playing, onToggle, clearSelection, keyRef } = props;
  const usable = dropsUsable(state);
  // engine lost: the map can't be changed; hearing and moving the playhead still work
  const locked = state.readOnly;
  const a = usable ? state.data : null;
  const found = useMemo(() => (a ? foundList(a) : []), [a]);
  const maybes = useMemo(() => (a ? maybeList(a) : []), [a]);
  const progress = useMemo(() => (a ? dropsProgress(a) : null), [a]);

  // the tab: remembered per project, else Found while anything is unconfirmed, then Maybe, then Missed one?
  const [stored, setStored] = useState<{ id: string; v: DropsTab | null }>(() => ({ id: projectId, v: readTab(projectId) }));
  if (stored.id !== projectId) setStored({ id: projectId, v: readTab(projectId) });
  // the default is picked once, when the map is known: it never jumps while you work through a list
  else if (stored.v === null && progress) setStored({ id: projectId, v: defaultTab(progress) });
  const tab: DropsTab = (stored.id === projectId ? stored.v : null) ?? (progress ? defaultTab(progress) : "found");
  const possibleSelected = useRef(false);
  possibleSelected.current = resolved?.kind === "possible";
  const chooseTab = useCallback(
    (v: DropsTab) => {
      writeTab(projectId, v);
      setStored({ id: projectId, v });
      // a maybe left selected would turn D into "make that one a drop": Missed one? starts clear
      if (v === "missed" && possibleSelected.current) clearSelection();
    },
    [projectId, clearSelection],
  );

  // the one shown on each list: the drop selected on the timeline, else the last one flipped to
  const [foundT, setFoundT] = useState<number | null>(null);
  const [maybeT, setMaybeT] = useState<number | null>(null);
  const selKind = resolved?.kind;
  const selT = resolved && (resolved.kind === "drop" || resolved.kind === "possible") ? resolved.drop.t : null;
  const selDismissed = resolved?.kind === "possible" && resolved.drop.dismissed;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  useEffect(() => {
    if (selT === null) return;
    // [ ] and ⌥[ ⌥] (or a click on the timeline) flip the lists; Missed one? stays put while you add drops
    if (selKind === "drop") {
      setFoundT(selT);
      if (tabRef.current === "maybe") chooseTab("found");
    } else if (selKind === "possible") {
      // a dismissed one (clicked under Show suggested drops) is shown on Maybe with "It's a drop after all"
      if (!selDismissed) setMaybeT(selT);
      if (tabRef.current === "found") chooseTab("maybe");
    }
  }, [selKind, selT, selDismissed, chooseTab]);

  let fi = indexAt(found, selKind === "drop" ? selT : null);
  if (fi < 0) fi = indexAt(found, foundT);
  if (fi < 0) fi = Math.max(0, found.findIndex((d) => !d.confirmed));
  const cur: EffectiveDrop | undefined = found[fi];
  let mi = indexAt(maybes, selKind === "possible" ? selT : null);
  if (mi < 0) mi = indexAt(maybes, maybeT);
  if (mi < 0) mi = 0;
  // a dismissed possible drop selected on the timeline is the one shown (not another maybe)
  const dismissedSel = resolved?.kind === "possible" && resolved.drop.dismissed ? resolved.drop : null;
  const maybe: EffectiveDrop | undefined = dismissedSel ?? maybes[mi];

  const pickFound = useCallback((d: EffectiveDrop) => {
    setFoundT(d.t);
    select({ kind: "drop", t: d.t }, d.t);
  }, [select]);
  const pickMaybe = useCallback((d: EffectiveDrop) => {
    setMaybeT(d.t);
    select({ kind: "possible", t: d.t }, d.t);
  }, [select]);

  const likely = useMemo(() => maybes.filter((d) => (d.score ?? 0) >= LIKELY), [maybes]);
  const unlikely = useMemo(() => maybes.filter((d) => d.score !== undefined && d.score < UNLIKELY), [maybes]);

  // ---- Watch every drop: each found drop from WATCH_BEFORE bars before to WATCH_AFTER after, back to back ----
  const [watching, setWatching] = useState(false);
  const watchRef = useRef({ found, fi, playing, now, playFrom, pickFound: (_d: EffectiveDrop) => {}, period: 0.5, announce: props.announce });
  watchRef.current = { found, fi, playing, now, playFrom, pickFound, period: a ? beatPeriod(a.grid) : 0.5, announce: props.announce };
  const stopWatch = useCallback(() => setWatching(false), []);
  const batchHead = useRef<HTMLHeadingElement>(null);
  const startWatch = () => {
    if (!found.length) return;
    const first = found[fi] ?? found[0];
    pickFound(first);
    playFrom(first.t);
    setWatching(true);
  };
  useEffect(() => {
    if (!watching) return;
    let started = false;
    const id = window.setInterval(() => {
      const w = watchRef.current;
      if (w.playing) started = true;
      else if (started) return setWatching(false); // paused by hand: the watch ends there
      const d = w.found[w.fi];
      if (!d || w.now() < d.t + WATCH_AFTER * 4 * w.period) return;
      const next = w.found[w.fi + 1];
      if (!next) {
        setWatching(false);
        return w.announce(`Watched all ${w.found.length} drops.`);
      }
      w.pickFound(next);
      w.playFrom(next.t);
    }, 200);
    return () => window.clearInterval(id);
  }, [watching]);

  const done = !!progress?.done;
  const allConfirmed = !!progress && progress.confirmed === progress.found;

  // ---- actions (also the Y / N keys) ----
  // off the bar line (after a bar shift): Yes snaps it to the nearest bar line and confirms it, one step
  const snap = a && cur?.off_downbeat ? edits.snapConfirm(a, cur) : null;
  const cantConfirm = !!cur?.off_downbeat && !snap;
  const yesFound = () => {
    if (!a || !cur || cantConfirm || locked) return;
    if (snap) edit(snap);
    else if (!cur.confirmed) edit({ ...edits.confirmDrop(a, cur), select: undefined }); // the walk picks what's selected next
    const next = nextUnconfirmed(found, fi);
    if (next >= 0) pickFound(found[next]);
  };
  // the one after the shown one on the Maybe list; the last one answered clears the selection
  // (a dismissed possible drop must not stay drawn when Show suggested drops is off)
  const nextMaybe = () => {
    const rest = dismissedSel ? maybes : maybes.filter((_, i) => i !== mi);
    if (!rest.length) clearSelection();
    else if (!dismissedSel) pickMaybe(maybes[(mi + 1) % maybes.length]);
    else pickMaybe(maybes[mi]);
  };
  // ‹ › on Maybe, and ⌥[ ⌥] anywhere on the Drops step: the Maybe list, strongest first
  const stepMaybe = (dir: 1 | -1) => {
    if (!maybes.length) return;
    pickMaybe(maybes[dismissedSel ? (dir === 1 ? mi : nextIndex(maybes, mi, -1)) : nextIndex(maybes, mi, dir)]);
  };
  const firstMaybe = (dir: 1 | -1) => {
    if (maybes.length) pickMaybe(maybes[dir === 1 ? 0 : maybes.length - 1]);
  };
  const yesMaybe = () => {
    if (!a || !maybe || locked) return;
    edit({ ...edits.promoteConfirmed(a, maybe), select: undefined });
    if (dismissedSel) clearSelection();
    else nextMaybe();
  };
  const noMaybe = () => {
    if (!a || !maybe || dismissedSel || locked) return;
    edit(edits.dismiss(a, maybe));
    nextMaybe();
  };
  // on the Drops step a drop you add is one you heard: added with its time confirmed, one step
  const dropHere = () => {
    if (!a || locked) return;
    const e = edits.addConfirmed(a, now());
    if (e) edit(e);
  };
  const keyActs = useRef({ tab, yesFound, yesMaybe, noMaybe, dropHere, stepMaybe, firstMaybe, chooseTab, announce: props.announce, usable, locked, hasMaybe: !!maybe, selPossible: !!resolved && resolved.kind === "possible" });
  keyActs.current = { tab, yesFound, yesMaybe, noMaybe, dropHere, stepMaybe, firstMaybe, chooseTab, announce: props.announce, usable, locked, hasMaybe: !!maybe, selPossible: !!resolved && resolved.kind === "possible" };
  useEffect(() => {
    keyRef.current = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return false;
      const k = keyActs.current;
      if (!k.usable) return false;
      if (e.altKey) {
        if (e.code !== "BracketLeft" && e.code !== "BracketRight") return false;
        e.preventDefault();
        if (k.tab !== "maybe") {
          // coming from Found / Missed one?: ⌥] starts at the strongest maybe, ⌥[ at the weakest
          k.chooseTab("maybe");
          k.firstMaybe(e.code === "BracketRight" ? 1 : -1);
        } else k.stepMaybe(e.code === "BracketRight" ? 1 : -1);
        return true;
      }
      // engine lost: Y, N and D change nothing, and say why
      if (k.locked) {
        const ours = e.code === "KeyY" || e.code === "KeyD" || (e.code === "KeyN" && k.tab === "maybe");
        if (!ours) return false;
        e.preventDefault();
        if (!e.repeat) k.announce(DROPS_ENGINE_WAIT);
        return true;
      }
      let act: (() => void) | null = null;
      if (e.code === "KeyY") act = k.tab === "found" ? k.yesFound : k.tab === "maybe" ? k.yesMaybe : k.dropHere;
      else if (e.code === "KeyN" && k.tab === "maybe") act = k.noMaybe;
      else if (e.code === "KeyD" && k.tab === "maybe" && k.hasMaybe) act = k.yesMaybe;
      // D on Missed one? always adds at the playhead; on Found a possible drop selected is the song map's (D makes it a drop)
      else if (e.code === "KeyD" && (k.tab === "missed" || !k.selPossible)) act = k.dropHere;
      if (!act) return false; // N on Found / Missed one?: not ours
      e.preventDefault();
      if (!e.repeat) act();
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

  const hear = (t: number) => (
    <Button size="lg" className="drops-hear" onClick={() => playFrom(t)}>
      ▶ Hear it, from 2 bars before <KeyHint keys="A" />
    </Button>
  );

  const lockedNote = locked ? <p className="muted disabled-reason">{DROPS_ENGINE_WAIT}</p> : null;

  let body: ReactNode;
  let keys: ReactNode;
  if (tab === "found") {
    keys = (
      <>
        ‹ › or <kbd>[ ]</kbd> flip through · <kbd>Y</kbd> yes · <kbd>D</kbd> add a drop at the playhead
      </>
    );
    const chip = cur ? unsureChip(cur) : null;
    body = (
      <>
        {cur ? (
          <>
            <Nav
              prev="Previous drop"
              next="Next drop"
              title={`Drop ${fi + 1}`}
              of={found.length}
              at={where(a, cur.t)}
              onPrev={() => pickFound(found[nextIndex(found, fi, -1)])}
              onNext={() => pickFound(found[nextIndex(found, fi, 1)])}
            />
            <div className="stack drops-card">
              {chip && (
                <p className="drops-chip">
                  <span aria-hidden="true">▲</span> {chip}
                </p>
              )}
              {cur.from_file && <p className="drops-chip likely">Confirmed by its track's own file.</p>}
              {hear(cur.t)}
              <h4 className="drops-ask">Does the drop hit here?</h4>
              {allConfirmed ? (
                <p className="drops-done">All found drops confirmed.</p>
              ) : cantConfirm ? (
                <p className="muted">This drop is off the beat grid. Move it a bar earlier or later first.</p>
              ) : (
                <Button variant="primary" size="lg" disabled={locked} onClick={yesFound}>
                  ✓ Yes, it's right — next
                </Button>
              )}
              <div className="row drops-pair">
                <Button
                  disabled={locked}
                  onClick={() => {
                    const to = stepDownbeat(a.grid, cur.t, -1);
                    if (to) edit(edits.moveDrop(a, cur, to));
                  }}
                >
                  ◂ 1 bar earlier
                </Button>
                <Button
                  disabled={locked}
                  onClick={() => {
                    const to = stepDownbeat(a.grid, cur.t, 1);
                    if (to) edit(edits.moveDrop(a, cur, to));
                  }}
                >
                  1 bar later ▸
                </Button>
              </div>
              <Button
                variant="ghost"
                className="danger-text drops-remove"
                disabled={locked}
                onClick={() => {
                  edit(edits.removeDrop(a, cur));
                  const near = found[fi + 1] ?? found[fi - 1];
                  if (near) pickFound(near);
                }}
              >
                Not a drop, remove it
              </Button>
              {lockedNote}
            </div>
          </>
        ) : (
          <p className="muted">{COPY.noDrops}</p>
        )}
        {found.length > 1 && (
          <div className="stack-tight">
            {watching ? (
              <Button onClick={() => { stopWatch(); if (playing) onToggle(); }}>■ Stop watching</Button>
            ) : (
              <Button onClick={startWatch}>{`▶ Watch every drop (${found.length})`}</Button>
            )}
            <p className="muted help" aria-live="polite">
              {watching ? `Watching Drop ${fi + 1} of ${found.length}. Say yes or move it as it plays.` : "Plays each drop from 2 bars before to 4 after, one after another. Say yes or move it as it plays."}
            </p>
          </div>
        )}
        {allConfirmed && !done && (
          <Button variant="primary" onClick={() => chooseTab("maybe")}>
            Go to Maybe
          </Button>
        )}
        {found.length > 0 && (
          <div>
            <h3 className="side-sub">Found drops</h3>
            <ul className="rows drops-list" aria-label="Found drops">
              {found.map((d, i) => {
                const status = dropStatus(d);
                return (
                  <li key={d.t}>
                    <button type="button" className="drops-row" aria-current={i === fi ? "true" : undefined} onClick={() => pickFound(d)}>
                      <span className="drops-n">{i + 1}</span>
                      <span className="mono">{fmtShort(d.t)}</span>
                      <span className={`drops-status ${status === "Confirmed" ? "ok" : status === "Needs a listen" ? "warn" : "muted"}`}>{status}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </>
    );
  } else if (tab === "maybe") {
    keys = (
      <>
        <kbd>⌥[ ⌥]</kbd> flip through · <kbd>Y</kbd> make it a drop · <kbd>N</kbd> not a drop
      </>
    );
    body = dismissedSel ? (
      <>
        <div className="row drops-nav">
          <h3 className="drops-title grow">Marked not a drop</h3>
          <span className="mono muted drops-at">{where(a, dismissedSel.t)}</span>
        </div>
        <div className="stack drops-card">
          <p className="muted">You said this one isn't a drop. Hear it again if you're not sure.</p>
          {hear(dismissedSel.t)}
          <Button variant="primary" size="lg" disabled={locked} onClick={yesMaybe}>
            ＋ It's a drop after all
          </Button>
          {maybes.length > 0 && <Button onClick={() => pickMaybe(maybes[mi])}>Back to the maybes</Button>}
          {lockedNote}
        </div>
      </>
    ) : maybe ? (
      <>
        <Nav
          prev="Previous maybe"
          next="Next maybe"
          title={`Maybe ${maybePosition(progress, mi)}`}
          of={progress.maybe}
          at={where(a, maybe.t)}
          onPrev={() => stepMaybe(-1)}
          onNext={() => stepMaybe(1)}
        />
        <div className="stack drops-card">
          {likelihood(maybe) ? (
            <p className={`drops-chip${likelihood(maybe) === "Likely a drop" ? " likely" : likelihood(maybe) === "Unlikely" ? " unlikely" : ""}`}>
              {likelihood(maybe)} · {likelihoodWhy(maybe)}.
            </p>
          ) : (
            <p className="muted">MultiCut heard a big change here but isn't sure it's a drop. Strongest first.</p>
          )}
          {hear(maybe.t)}
          <h4 className="drops-ask">Is this a drop?</h4>
          <Button variant="primary" size="lg" disabled={locked} onClick={yesMaybe}>
            ＋ Yes, make it a drop — next
          </Button>
          <Button disabled={locked} onClick={noMaybe}>No, not a drop — next</Button>
          <p className="muted help">“Not a drop” hides it from this list. You can still find it under View › Suggested drops.</p>
          {lockedNote}
        </div>
        {(likely.length > 1 || unlikely.length > 1) && (
          <div className="stack-tight drops-batch">
            <h3 className="side-sub" ref={batchHead} tabIndex={-1}>Answer them all at once</h3>
            {likely.length > 1 && (
              <Button disabled={locked} onClick={() => { edit(edits.promoteMany(a, likely)); clearSelection(); batchHead.current?.focus(); }}>
                <span aria-hidden="true">+</span> {`Make the ${likely.length} likely ones drops`}
              </Button>
            )}
            {unlikely.length > 1 && (
              <Button disabled={locked} onClick={() => { edit(edits.dismissMany(a, unlikely)); clearSelection(); batchHead.current?.focus(); }}>
                {`Mark the ${unlikely.length} unlikely ones not drops`}
              </Button>
            )}
            <p className="muted help">Sorted by how strongly the kick and bass come back. One undo puts them all back.</p>
          </div>
        )}
      </>
    ) : (
      <>
        <p className="drops-done">No maybes left.</p>
        {!done && (
          <Button variant="primary" onClick={() => chooseTab("found")}>
            Go to Found
          </Button>
        )}
      </>
    );
  } else {
    keys = (
      <>
        When every drop is set: <b>Drops done: continue to Cuts</b> in the bar above.
      </>
    );
    const missed = a.missed ?? [];
    const skip = (dir: 1 | -1) => {
      const t0 = now();
      const to = stepDownbeat(a.grid, t0, dir * SKIP_BARS);
      seekTo(to ? to.t : t0 + dir * SKIP_BARS * 4 * beatPeriod(a.grid));
    };
    body = (
      <div className="stack drops-card">
        <h3 className="drops-title">Add a drop MultiCut missed</h3>
        <p className="muted">Skip through the set and listen. When a drop hits, mark it. It snaps to the nearest bar.</p>
        {missed.length > 0 && (
          <div className="stack-tight">
            <h4 id={missedHeadId} className="side-sub">
              Where the bass gets big with no drop marked
            </h4>
            <ul className="rows drops-list" aria-labelledby={missedHeadId}>
              {missed.map((m) => {
                const i = m.song_id ? a.songs.findIndex((s) => s.id === m.song_id) : -1;
                const song = i >= 0 ? songName(a.songs[i], i) : songLabel(a, m.t);
                return (
                  <li key={m.t}>
                    <button type="button" className="drops-row" onClick={() => playFrom(m.t)}>
                      <span className="mono">{fmtShort(m.t)}</span>
                      <span className="muted grow">{song ? `${song} · bass jumps` : "Bass jumps"}</span>
                      <span aria-hidden="true">▶</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <div className="row drops-pair">
          <Button onClick={() => skip(-1)}>◂ 8 bars</Button>
          <Button onClick={onToggle}>{playing ? "❚❚ Pause" : "▶ Play"}</Button>
          <Button onClick={() => skip(1)}>8 bars ▸</Button>
        </div>
        <Button variant={done ? "secondary" : "primary"} size="lg" disabled={locked} onClick={dropHere}>
          {`＋ Drop here (D)${hereT !== null ? ` · ${fmtShort(hereT)}` : ""}`}
        </Button>
        {lockedNote}
        <p className="muted help">Or play the set from anywhere and press D the moment a drop hits.</p>
      </div>
    );
  }

  return (
    <section className="tl-side panel drops-panel" aria-label="Drops">
      <div className="panel-head drops-tabs">
        <Tabs
          label="Drops to go through"
          idPrefix="drops"
          value={tab}
          onChange={(v) => chooseTab(v as DropsTab)}
          tabs={[
            { id: "found", label: "Found", sub: `${progress.confirmed} of ${progress.found} confirmed`, ariaLabel: `Found, ${progress.confirmed} of ${progress.found} confirmed` },
            { id: "maybe", label: "Maybe", sub: `${progress.maybeLeft} of ${progress.maybe} left`, ariaLabel: `Maybe, ${progress.maybeLeft} of ${progress.maybe} left` },
            { id: "missed", label: "Missed one?", sub: "add your own", ariaLabel: "Missed one?, add your own" },
          ]}
        />
      </div>
      <div className="panel-body stack" role="tabpanel" id={`drops-panel-${tab}`} aria-labelledby={`drops-tab-${tab}`}>
        {/* a re-run of this master failed: this map is still the answer; offer the re-run, plainly */}
        {state.failure && (
          <div className="notice error">
            <p className="grow">{state.failure.text}</p>
            <Button disabled={!!props.rerunBlocked} onClick={props.onRerun}>
              Try again
            </Button>
          </div>
        )}
        {body}
      </div>
      <div className="drops-keys muted">
        <p>{keys}</p>
        <Button variant="ghost" size="sm" className="drops-summary" onClick={props.onSummary}>
          Song map summary
        </Button>
      </div>
    </section>
  );
}

export default memo(DropsPanel);
