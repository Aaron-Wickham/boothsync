import { useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { LiveColourContext } from "../lib/liveColour";
import { api, ApiError } from "../api/client";
import type { Camera, Fps, Job, Project, Recording, SyncResult } from "../api/types";
import { describeError, jobErrorReason, plainJobError } from "../lib/errors";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { checkedByUser, openWarn, placedByClock, reasonText } from "../lib/reasons";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { toMaster } from "../lib/syncMap";
import {
  cycleZoom,
  detailsRows,
  frameS as frameOf,
  jumpPoint,
  movedText,
  movesPhrase,
  nextOutlier,
  offsetText,
  queueBusy,
  rowStatus,
  startsText,
  ZOOMS,
  type NudgeQueueState,
} from "../lib/syncReview";
import ConfirmDialog from "./ConfirmDialog";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Disclosure, Panel } from "../ui/Panel";
import { Segmented } from "../ui/Segmented";
import { StatusDot } from "../ui/StatusDot";
import LineUpByHand, { plainTime } from "./ManualOffset";
import ErrorDetails from "./ErrorDetails";
import { SyncBar, SyncLeft } from "./LiveJobs";
import ProxyFrame from "./ProxyFrame";
import Waveform from "./Waveform";
import RoomSpot from "./RoomSpot";
import SyncDetails from "./SyncDetails";
import { musicOfflineText, recGone } from "../lib/missing";
import SyncFineTune, { ZOOM_LABEL } from "./SyncFineTune";
import { useSyncView } from "../lib/useSyncView";
import { useSyncTraces } from "../lib/useSyncTraces";
import { useSyncAudition } from "../lib/useSyncAudition";

const MS10 = 0.01;
/** PageUp/PageDown and [ ] step on the time bar (no check points): one engine window step. */
const TIMEBAR_STEP_S = 30;

interface Props {
  project: Project;
  camera: Camera;
  recording: Recording;
  /** Optimistic while a nudge is queued, else the stored result. */
  sync: SyncResult | undefined;
  queue: NudgeQueueState | undefined;
  syncJob: Job | undefined;
  readOnly: boolean;
  /** The screen is put away (the project's drive is gone): nothing plays. */
  away?: boolean;
  onNudge: (delta: number) => void;
  onRetryNudge: () => void;
  onDismissNudge: () => void;
  refetch: () => Promise<Project | null>;
  upsertJob: (job: Job) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** The next camera that needs a look, once this one is settled. */
  next: { id: string; label: string } | null;
  onNext: (id: string) => void;
  /** This camera's recordings when it has more than one ("Part 1", "Part 2"), in the order they were shot. */
  parts: { id: string; name: string; needsLook: boolean }[];
  onPart: (id: string) => void;
  /** "Looks off?" was pressed on a camera that is in time: the guided fix is open. */
  fixing: boolean;
  onFixing: (open: boolean) => void;
}

/** "Another spot" goes a quarter of the way through the recording's spots, so a slip shows. */
const SPOT_JUMPS = 4;

/**
 * Where Space means "audition": nothing focused, the table, the check-point strip, the waveform, and
 * the controls marked `data-space="audition"` (nudge, zoom, mark and step buttons, Audition, Loop).
 * Everywhere else (Try again, Undo, Sync again, Continue, dialogs, text fields) Space keeps its own meaning.
 */
const spaceAuditions = (t: EventTarget | null) => {
  if (!(t instanceof Element) || t === document.body || t === document.documentElement) return true;
  if (t.closest("input, textarea, select, summary, .sync-table button")) return false;
  return !!t.closest('.sync-table, .inspector .side-title, [role="listbox"], .waveform, [data-space="audition"]');
};


export default function SyncInspector(props: Props) {
  const { project, camera, recording: rec, sync, queue, syncJob, readOnly, onNudge, refetch, upsertJob, headingRef, onFixing } = props;
  const fps: Fps = useMemo(() => project.settings.fps ?? { num: 30, den: 1 }, [project.settings.fps]);
  const frame = frameOf(fps);
  const status = rowStatus(sync, syncJob);
  const running = syncJob?.status === "running" || syncJob?.status === "queued";
  const stored = sync?.status;
  const hasResult = stored === "ok" || stored === "needs_review" || stored === "manual";
  const fitted = stored === "ok" || stored === "needs_review";
  const needsOffset = stored === "manual_required";
  const label = recordingLabel(rec, camera, project);
  const fileShort = stemText(label);
  const checked = checkedByUser(sync);
  const orderedReasons = useMemo(() => [...(sync?.reasons ?? [])].sort((a, b) => Number(b.level === "warn") - Number(a.level === "warn")), [sync?.reasons]);
  const masterAvailable = !!project.master_audio && !project.master_offline;
  const locked = readOnly || running;
  const sectionRef = useRef<HTMLDivElement>(null);

  const syncView = useSyncView({ project, camera, rec, sync, fps, stored, hasResult, needsOffset, fixing: props.fixing });
  const {
    masterT, setMasterT, mappedRecT, pointIdx, visited, windows, res, selectPoint, zoom, setZoom, mode, modeLabel, pickMode, win, ticks,
    isRoom, silentCamera, fixShown, toolsOpen, setToolsOpen, wavesShown, lineUpShown, setLineUp, openLineUp, openManual,
    typedOpen, setTypedOpen, manualInput, camT, setCamT, frameRecT, linedUp, setLinedUp,
  } = syncView;

  const { onWidth, masterPeaks, camSpan, camSilent, loadingMaster, loadingCam, noun, waveErrorText, setMasterError, setCamError, setRetryToken } = useSyncTraces({ project, rec, sync, hasResult, masterAvailable, view: syncView });

  const audition = useSyncAudition({ project, rec, sync, hasResult, masterAvailable, away: props.away ?? false, view: syncView });
  const {
    player, playing, playingRef, loop, setLoop, playheadEl, auditionError, auditionReason, original, ranges, clipLen, canAudition,
    hearRoom, roomAlone, hearSide, toggleAudition, playAgain, setAgain,
  } = audition;

  // ---- mutations -------------------------------------------------------------
  const [announce, setAnnounce] = useState("");
  const say = useCallback((text: string) => setAnnounce((cur) => (cur === text ? `${text}​` : text)), []);
  const lastMode = useRef(mode);
  useEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    say(`${modeLabel} view`);
  }, [mode, modeLabel, say]);
  const canNudge = !locked && hasResult;
  const nudge = useCallback(
    (delta: number) => {
      if (!canNudge || !sync) return;
      setLinedUp(false);
      onFixing(true); // a move made with the keys shows what it did
      onNudge(delta);
      say(`${camera.label}: ${movedText(sync.nudge_s + delta, fps)}`);
      if (playingRef.current) setAgain((n) => n + 1);
    },
    [canNudge, sync, onNudge, onFixing, say, camera.label, fps, setLinedUp, playingRef, setAgain],
  );
  const resetNudge = useCallback(() => {
    if (sync && Math.abs(sync.nudge_s) > 5e-7) nudge(-sync.nudge_s);
  }, [sync, nudge]);

  const busyQueue = queueBusy(queue);
  const [accepting, setAccepting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Undone here: said until the next "Looks right". */
  const [undone, setUndone] = useState(false);
  /** The accept stopped being the last decision before Undo reached the engine. */
  const [undoGone, setUndoGone] = useState(false);
  const canAccept = stored === "needs_review" && !locked && !accepting && !busyQueue;
  const acceptingRef = useRef(false);
  const accept = useCallback(async () => {
    if (!canAccept || acceptingRef.current) return;
    acceptingRef.current = true;
    setAccepting(true);
    setActionError(null);
    try {
      await api.acceptSync(project.id, rec.id);
      await refetch();
      setLineUp(false);
      setTypedOpen(false);
      setLinedUp(false);
      setUndone(false);
      setUndoGone(false);
      setToolsOpen(false);
      onFixing(false);
      say(`${camera.label} is in time.`);
    } catch (e) {
      setActionError(describeError(e, "Couldn't save that. Try again."));
    } finally {
      acceptingRef.current = false;
      setAccepting(false);
    }
  }, [canAccept, project.id, rec.id, refetch, say, camera.label, onFixing, setLineUp, setLinedUp, setToolsOpen, setTypedOpen]);

  const [undoing, setUndoing] = useState(false);
  const undo = async () => {
    setUndoing(true);
    setActionError(null);
    try {
      await api.unacceptSync(project.id, rec.id);
      await refetch();
      setUndone(true);
      say(`${camera.label} needs a look again.`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "not_undoable") {
        // something else was decided since: the stored result no longer offers Undo
        setUndoGone(true);
        await refetch().catch(() => null);
      } else setActionError(describeError(e, "Couldn't undo that. Try again.", { plainOnly: true }));
    } finally {
      setUndoing(false);
    }
  };

  const [confirmRerun, setConfirmRerun] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const hasNudge = !!sync && Math.abs(sync.nudge_s) > 5e-7;
  const rerun = async () => {
    setRerunning(true);
    setRerunError(null);
    try {
      upsertJob(await api.resyncOne(project.id, rec.id));
      setConfirmRerun(false);
      setUndone(false);
    } catch (e) {
      const msg = describeError(e, "Couldn't start the sync. Try again.");
      if (confirmRerun) setRerunError(msg);
      else setActionError(msg);
    } finally {
      setRerunning(false);
    }
  };
  const askRerun = () => (hasNudge || stored === "manual" ? setConfirmRerun(true) : void rerun());

  const saveManual = useCallback(
    async (offset: number) => {
      await api.setManualOffset(project.id, rec.id, offset);
      await refetch();
      setLineUp(false);
      setTypedOpen(false);
      setUndone(false);
      setLinedUp(true);
      onFixing(false);
      say(`${camera.label} lined up.`);
    },
    [project.id, rec.id, refetch, say, camera.label, onFixing, setLineUp, setLinedUp, setTypedOpen],
  );

  /** The button and its key: a sync that waits is accepted, a fine one closes the fix. */
  const looksRight = () => {
    if (stored === "needs_review") return void accept();
    setToolsOpen(false);
    onFixing(false);
  };

  // ---- keys ------------------------------------------------------------------
  const keys = useRef({ mode, pickMode, selectPoint, nudge, resetNudge, looksRight, toggleAudition, openManual, pointIdx, windows, lineUpShown, leaveLineUp: needsOffset ? null : () => setLineUp(false), wavesShown, canListen: !silentCamera && !needsOffset, say });
  keys.current = { mode, pickMode, selectPoint, nudge, resetNudge, looksRight, toggleAudition, openManual, pointIdx, windows, lineUpShown, leaveLineUp: needsOffset ? null : () => setLineUp(false), wavesShown, canListen: !silentCamera && !needsOffset, say };
  useEffect(() => {
    let swallowSpaceUp = false;
    const onKey = (e: KeyboardEvent) => {
      // nothing acts behind an open menu, popover, dialog or tour (Esc is the layer stack's)
      if (topLayerOpen() || isTyping(e.target)) return;
      const k = keys.current;
      const noMods = !e.metaKey && !e.ctrlKey;
      if (noMods && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        e.preventDefault();
        const dir = e.code === "BracketRight" ? 1 : -1;
        const ws = k.windows;
        if (!ws.length) {
          if (!e.altKey) setMasterT((t) => Math.max(0, t + dir * TIMEBAR_STEP_S));
        } else if (e.shiftKey) k.selectPoint(jumpPoint(ws, dir > 0 ? "last" : "first"));
        else if (e.altKey) {
          const i = nextOutlier(ws, k.pointIdx, dir);
          if (i >= 0) k.selectPoint(i);
        } else k.selectPoint(Math.max(0, Math.min(ws.length - 1, k.pointIdx + dir)));
        return;
      }
      if (e.altKey && noMods) {
        const nudgeKey = e.key === "ArrowRight" || e.key === "ArrowLeft" || e.code === "Digit0";
        if (nudgeKey && k.lineUpShown) {
          // the flow sets the offset; a nudge would move the old fit underneath it
          e.preventDefault();
          k.say("Moving is off while lining up by hand.");
        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const sign = e.key === "ArrowRight" ? 1 : -1;
          k.nudge(sign * (e.shiftKey ? MS10 : frame));
        } else if (e.code === "Digit0") {
          e.preventDefault();
          k.resetNudge();
        }
        return;
      }
      if (!noMods || e.altKey) return;
      if (e.key === "Escape" && k.lineUpShown && k.leaveLineUp) {
        // M opened it; Esc is its Back
        e.preventDefault();
        k.leaveLineUp();
      } else if (e.key === "Enter" && e.shiftKey) {
        // only where he is looking: a stray ⇧↵ in the table must not accept a row
        if (e.target instanceof Element && sectionRef.current?.contains(e.target)) {
          e.preventDefault();
          // Accept is hidden while lining up by hand: ⇧↵ must not accept the fit behind it
          // (a silent camera or one that must be lined up has no listening to go back to)
          if (k.lineUpShown) k.say(k.canListen ? "Go back first, then press Looks right." : "Press These line up when both are on the same moment.");
          else k.looksRight();
        }
      } else if (e.key === " " && spaceAuditions(e.target)) {
        // also on a just-clicked nudge button or the strip: Space means listen, never "press again"
        e.preventDefault();
        swallowSpaceUp = true;
        k.toggleAudition();
      } else if (e.code === "KeyZ" && k.wavesShown) {
        e.preventDefault();
        setZoom((z) => cycleZoom(z, e.shiftKey ? -1 : 1));
      } else if (e.code === "KeyB" && !e.shiftKey && k.wavesShown) {
        e.preventDefault();
        k.pickMode(k.mode === "beats" ? "waveform" : "beats");
      } else if (e.code === "KeyM" && !e.shiftKey) {
        e.preventDefault();
        k.openManual();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && swallowSpaceUp) {
        swallowSpaceUp = false;
        e.preventDefault(); // a focused button would otherwise activate on keyup
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [frame, setMasterT, setZoom]);

  // ---- render ----------------------------------------------------------------
  const effective = sync ? sync.offset_s + sync.nudge_s : 0;
  const failedJob = syncJob?.status === "failed" ? syncJob : null;
  const warnReason = openWarn(sync);
  const acceptedView = stored === "ok" && !!sync?.pre_accept;
  const canUndo = acceptedView && !busyQueue && !locked;
  const settled = (stored === "ok" || stored === "manual") && !failedJob && !lineUpShown && !fixShown;
  const details: [string, string][] = [
    ...(fitted && sync ? detailsRows(sync, rec.duration_s, fps) : stored === "manual" ? [["In numbers", `Start ${offsetText(effective)}`] as [string, string]] : []),
    ["Listening span", `${offsetText(win.start)} – ${offsetText(win.end)} (music)`],
  ];
  // a fine result that was placed from the camera's clock, not matched by sound, and that nobody has decided on
  const byClock = status === "ok" && placedByClock(sync) && (sync?.decision_rev ?? 0) === 0;
  // a sync without its files can only fail, and a failed job reads "couldn't sync" on a good row
  const rerunOffline = project.master_audio && project.master_offline ? musicOfflineText(project) : rec.offline ? `${isRoom ? "These" : "This camera's"} files ${recGone(rec) ? "were moved or deleted." : "are offline. Connect their drive."}` : null;
  /** one press of the two big buttons: a frame of picture, or for room sound 10 ms, where an echo starts */
  const step = isRoom ? MS10 : frame;
  const thing = isRoom ? "Room" : "Picture";
  const stepWords = isRoom ? "room sound 10 ms" : "picture one frame";
  const canRerun = !locked && !rerunning && !rerunOffline && !!project.master_audio;
  const moved = !!sync && Math.abs(sync.nudge_s) >= 5e-4;

  /** The two big buttons: move one frame and watch it again from the start of the clip. */
  const shift = (delta: number) => {
    nudge(delta);
    playAgain();
  };
  const anotherSpot = () => {
    if (windows.length) selectPoint((Math.max(0, pointIdx) + Math.max(1, Math.round(windows.length / SPOT_JUMPS))) % windows.length);
    else if (sync) {
      const t = (Math.max(0, mappedRecT) + rec.duration_s / SPOT_JUMPS) % Math.max(1, rec.duration_s);
      setMasterT(toMaster(sync, t));
    }
    playAgain();
  };
  /** The tools open under the fold on a short window: bring them up. */
  const showTools = useCallback((el: HTMLDivElement | null) => el?.scrollIntoView?.({ block: "nearest" }), []);

  const colours = useContext(LiveColourContext);
  // the span is what the picture runs through; a very short one is judged on its still, as you listen
  const follows = playing && !lineUpShown && hasResult && sync && clipLen >= ZOOMS[0];
  const followNow = useRef<() => number | null>(() => null);
  followNow.current = () => {
    const p = player.position();
    return p === null ? null : ranges.master.start + p;
  };
  const frameView = (
    <ProxyFrame
      src={rec.proxy_path ? api.proxyUrl(project.id, rec.id) : null}
      original={original ? { projectId: project.id, recording: rec } : null}
      cube={original ? colours[rec.id]?.original : colours[rec.id]?.preview}
      recT={frameRecT}
      durationS={rec.duration_s}
      frameS={frame}
      caption={lineUpShown ? `Camera ${plainTime(camT)}` : undefined}
      label={`${camera.label} picture`}
      follow={follows ? { now: () => followNow.current(), latency: () => player.latency?.() ?? 0, sync } : null}
    />
  );
  const waveView = (
    <div className="sync-nudge">
      {waveErrorText && (
        <Notice
          tone="error"
          action={{
            label: "Try again",
            onClick: () => {
              setMasterError(false);
              setCamError(false);
              setRetryToken((n) => n + 1);
            },
          }}
        >
          {waveErrorText}
        </Notice>
      )}
      <Waveform
        window={win}
        master={masterAvailable ? masterPeaks : null}
        camera={camSpan}
        ticks={ticks}
        loading={loadingMaster || loadingCam}
        label={`Music and ${camera.label} ${noun === "beats" ? "beats" : "waveforms"}, ${ZOOM_LABEL[zoom]} around the selected spot`}
        playhead={null}
        playheadRef={playheadEl}
        onWidth={onWidth}
        onDrag={hasResult && sync && canNudge && !lineUpShown ? nudge : undefined}
        title={`Filled: the music · line: ${camera.label}${ticks.length > 0 ? " · gridlines are frames" : ""}${hasResult && !lineUpShown ? " · drag the line to move it" : ""}`}
      />
      {camSilent && (
        <div className="row legend">
          <span className="muted">{isRoom ? "No room sound in this window" : "No camera audio in this window"}</span>
        </div>
      )}
    </div>
  );

  const playButton = (
    <Button
      size="lg"
      className="sync-listen"
      data-space="audition"
      aria-pressed={playing}
      title={isRoom ? "The music and the room together (Space)" : toolsOpen ? "Music in your left ear, camera in your right (Space)" : "Space"}
      disabled={!canAudition}
      onClick={toggleAudition}
    >
      <Icon name={playing ? "stop" : "play"} /> {playing ? "Stop" : fixShown ? "Play" : "Play to check"}
    </Button>
  );
  const playTrouble = (
    <>
      {auditionReason && <span className="muted">{auditionReason}</span>}
      {auditionError && (
        <p className="field-error" role="alert">
          {auditionError}
        </p>
      )}
    </>
  );

  const fix = fixShown && (
    <div className="sync-fix" role="group" aria-label={`Fix ${camera.label}`}>
      <div className="row wrap sync-say">
        <p className="t-heading">
          {stored === "needs_review" ? "Not sure about this one. Play it and check." : isRoom ? "Play it and listen for an echo." : "Play it and watch the hands."}
        </p>
        {stored === "needs_review" && warnReason && <span className="muted">{reasonText(warnReason, project)}</span>}
      </div>
      <div className="sync-moves">
        {playButton}
        <Button size="lg" data-space="audition" title={`Moves the ${stepWords} later (${isRoom ? "⇧⌥→" : "⌥→"})`} disabled={!canNudge} onClick={() => shift(step)}>
          {thing} is early
        </Button>
        <Button size="lg" data-space="audition" title={`Moves the ${stepWords} earlier (${isRoom ? "⇧⌥←" : "⌥←"})`} disabled={!canNudge} onClick={() => shift(-step)}>
          {thing} is late
        </Button>
      </div>
      {playTrouble}
      {(moved || busyQueue) && (
        <div className="row wrap">
          {moved && <span className="t-label moved-line">{movedText(sync!.nudge_s, fps)}</span>}
          {moved && (
            <Button variant="ghost" size="sm" title="⌥0" disabled={!canNudge} onClick={resetNudge}>
              Reset my moves
            </Button>
          )}
          {busyQueue && <span className="muted">Saving your move</span>}
        </div>
      )}
      <div className="row wrap sync-decide">
        <Button variant={stored === "needs_review" ? "primary" : "secondary"} className="sync-accept" title="⇧↵" disabled={stored === "needs_review" && !canAccept} onClick={looksRight}>
          {accepting ? "Saving…" : "Looks right"}
        </Button>
        <Button variant="ghost" disabled={!canAudition} onClick={anotherSpot}>
          Another spot
        </Button>
        {!failedJob && (
          <Button variant="ghost" title={rerunOffline ?? undefined} disabled={!canRerun} onClick={askRerun}>
            {rerunning ? "Starting…" : "Try again automatically"}
          </Button>
        )}
      </div>
      <Disclosure title="More tools" open={toolsOpen} onOpenChange={setToolsOpen}>
        {toolsOpen && (
          <div className="sync-tools" ref={showTools}>
            {!isRoom && waveView}
            <SyncFineTune
              windows={windows}
              residuals={res}
              frameS={frame}
              durationS={rec.duration_s}
              pointIdx={pointIdx}
              visited={visited}
              onSelectPoint={selectPoint}
              timeBar={{ value: Math.max(0, mappedRecT), bigStep: TIMEBAR_STEP_S, onPick: (t) => setMasterT(sync ? toMaster(sync, t) : t) }}
              mode={mode}
              onMode={pickMode}
              zoom={zoom}
              onZoom={setZoom}
              loop={loop}
              onLoop={() => setLoop((l) => !l)}
            />
            <div className="row wrap">
              <Button size="sm" title="M" disabled={locked} onClick={openLineUp}>
                Line up by hand
              </Button>
              <span className="muted">{`Starts ${startsText(effective).replace(/^With/, "with")}`}</span>
            </div>
            <SyncDetails project={project} reasons={orderedReasons} checked={checked} decided={stored === "ok" || stored === "manual"} rows={details} />
          </div>
        )}
      </Disclosure>
    </div>
  );

  const partIdx = props.parts.findIndex((p) => p.id === rec.id);
  return (
    <div ref={sectionRef} className={`inspector${running ? " dim-result" : ""}`}>
      <Panel
        title={camera.label}
        label={`Check ${camera.label}`}
        titleRef={headingRef}
        actions={
          props.parts.length > 1 && (
            <div className="sync-parts" title={label.name}>
              <Segmented
                label={`${camera.label} recordings`}
                size="sm"
                value={partIdx}
                options={props.parts.map((p, i) => ({ value: i, label: `Part ${i + 1}`, title: p.name, icon: p.needsLook ? <StatusDot kind="review" /> : undefined }))}
                onChange={(i) => props.onPart(props.parts[i].id)}
              />
            </div>
          )
        }
      >
        <div className={`sync-body${toolsOpen || lineUpShown ? " scrolls" : ""}`}>
          {lineUpShown ? (
            <>
              {needsOffset && <p className="t-heading">{isRoom ? "BoothSync couldn't match this one. Line it up by ear." : silentCamera ? "No sound on this camera. Line it up by eye." : "BoothSync couldn't match this one. Line it up by eye."}</p>}
              <LineUpByHand
                cameraLabel={camera.label}
                replacesFit={fitted}
                current={stored === "manual" && sync ? effective : null}
                fps={fps}
                frame={isRoom ? <RoomSpot projectId={project.id} recId={rec.id} label={`${camera.label} around the spot`} t={camT} span={zoom} durationS={rec.duration_s} mode={mode} /> : frameView}
                room={isRoom ? { playing: playing && hearRoom, canPlay: !!rec.proxy_path, onPlay: () => hearSide(true) } : undefined}
                masterView={waveView}
                camT={camT}
                camDurationS={rec.duration_s}
                onCamT={setCamT}
                masterT={masterT}
                masterDurationS={Math.max(project.master_audio?.duration_s ?? rec.duration_s, masterT)}
                onMasterT={setMasterT}
                playing={playing && !roomAlone}
                canPlay={masterAvailable}
                onPlay={isRoom ? () => hearSide(false) : toggleAudition}
                disabled={locked}
                onSave={saveManual}
                inputRef={manualInput}
                typedOpen={typedOpen}
                onTypedOpen={setTypedOpen}
                playReason={auditionReason}
                playError={auditionError}
                onBack={needsOffset ? null : { label: silentCamera ? "Close" : "Back", onClick: () => setLineUp(false) }}
              />
            </>
          ) : (
            isRoom ? waveView : <div className="sync-pic">{frameView}</div>
          )}

          {running && (
            <div className="sync-running" role="status">
              <p className="t-heading">
                {syncJob?.status === "queued" ? "Waiting to sync" : isRoom ? "Lining the room sound up with the music" : "Lining this camera up with the music"}
                {syncJob && <SyncLeft job={syncJob} />}
              </p>
              {syncJob && <SyncBar job={syncJob} label={`Sync progress for ${camera.label}, this recording`} />}
            </div>
          )}
          {failedJob && (
            <Notice
              tone="error"
              role="alert"
              action={
                // the one white button here, unless the earlier result can still be settled
                <Button variant={stored === "needs_review" || lineUpShown ? "secondary" : "primary"} disabled={readOnly || rerunning || !!rerunOffline} onClick={() => void rerun()}>
                  {rerunning ? "Starting…" : "Try again"}
                </Button>
              }
            >
              <p>{plainJobError("sync", camera.label)}</p>
              {rerunOffline && <p className="muted">{rerunOffline}</p>}
              <ErrorDetails raw={failedJob.error} why={jobErrorReason({ ...failedJob, retryable: true })} />
            </Notice>
          )}
          {!running && !hasResult && !needsOffset && !failedJob && (
            <Notice tone="info" action={{ label: rerunning ? "Starting…" : isRoom ? "Sync it" : "Sync this camera", disabled: !canRerun, onClick: () => void rerun() }}>
              {rerunOffline ?? "Not synced yet."}
            </Notice>
          )}

          {hasResult && !lineUpShown && !fixShown && !running && (
            <div className="row wrap sync-check">
              {playButton}
              {auditionReason || auditionError ? playTrouble : <span className="muted">{byClock ? `Too short to match by sound. Placed by the ${isRoom ? "recorder" : "camera"}'s clock.` : isRoom ? "You should hear one sound, not an echo." : "The hands should match the music."}</span>}
            </div>
          )}
          {fix}

          {queue?.error && (
            <Notice
              tone="error"
              role="alert"
              action={
                <span className="row">
                  {queue.lost.length > 0 && (
                    <Button disabled={readOnly} onClick={props.onRetryNudge}>
                      Try again
                    </Button>
                  )}
                  <Button variant="ghost" onClick={props.onDismissNudge}>
                    Dismiss
                  </Button>
                </span>
              }
            >
              {`Move didn't save. ${queue.error}`}
            </Notice>
          )}
          {acceptedView && !fixShown && (
            <Notice tone="info" role="status" action={canUndo ? { label: undoing ? "Undoing…" : "Undo", disabled: undoing, onClick: () => void undo() } : undefined}>
              You said this looks right.
            </Notice>
          )}
          {undoGone && !acceptedView && (
            <Notice tone="info" role="status">
              This can't be undone any more.
            </Notice>
          )}
          {linedUp && stored === "manual" && !lineUpShown && (
            <Notice tone="info" role="status">
              Lined up.
            </Notice>
          )}
          {undone && stored === "needs_review" && (
            <Notice tone="info" role="status">
              Undone.
            </Notice>
          )}
          {actionError && (
            <p className="field-error" role="alert">
              {actionError}
            </p>
          )}
          {settled && props.next && (
            <div className="row next-up">
              <Button variant="primary" onClick={() => props.onNext(props.next!.id)}>
                {`Next: check ${props.next.label}`} <Icon name="chevronRight" />
              </Button>
            </div>
          )}
        </div>
        <span className="sr-only" aria-live="polite">
          {announce}
        </span>
      </Panel>

      {confirmRerun && (
        <ConfirmDialog
          title="Sync this recording again?"
          confirmLabel="Try again"
          busyLabel="Starting…"
          busy={rerunning}
          error={rerunError}
          onConfirm={() => void rerun()}
          onCancel={() => {
            setConfirmRerun(false);
            setRerunError(null);
          }}
        >
          {`Sync ${camera.label} ${fileShort} again? ${stored === "manual" ? "The start time set by hand will be replaced." : `Your moves (${movesPhrase(sync?.nudge_s ?? 0, fps)}) will be replaced.`}`}
        </ConfirmDialog>
      )}
    </div>
  );
}
