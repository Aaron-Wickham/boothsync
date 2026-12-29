import { useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { LiveColourContext } from "../lib/liveColour";
import { playsOriginal } from "../lib/originalPlayer";
import { api, ApiError } from "../api/client";
import type { Camera, Fps, Job, Project, Recording, SyncResult } from "../api/types";
import { createAuditionPlayer, type AuditionSpec } from "../lib/audition";
import { describeError, jobErrorReason, plainJobError } from "../lib/errors";
import { runningPct } from "../lib/jobs";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { checkedByUser, openWarn, placedByClock, reasonText } from "../lib/reasons";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { toMaster, toRecording } from "../lib/syncMap";
import {
  auditionRanges,
  cameraRange,
  cycleZoom,
  defaultCheckPoint,
  detailsRows,
  frameS as frameOf,
  frameTicks,
  jumpPoint,
  lacksAudioTrack,
  movedText,
  movesPhrase,
  nextOutlier,
  offsetText,
  pointKey,
  queueBusy,
  residuals as residualsOf,
  rowStatus,
  startsText,
  windowAround,
  ZOOMS,
  type NudgeQueueState,
  type Zoom,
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
import { ProgressBar } from "./JobProgress";
import ProxyFrame from "./ProxyFrame";
import { chooseWaveMode, chosenWaveMode, defaultWaveMode, type WaveMode } from "../lib/waveMode";
import Waveform, { type PeakSpan } from "./Waveform";
import RoomSpot from "./RoomSpot";
import SyncDetails from "./SyncDetails";
import { leftText } from "../lib/timeLeft";
import { musicOfflineText, recGone } from "../lib/missing";
import { findRoom, soundKey } from "../lib/roomSound";
import SyncFineTune, { ZOOM_LABEL } from "./SyncFineTune";

const FALLBACK_WIDTH = 800;
/** Debounce for refetching peaks and audition clips after a nudge, zoom or resize. */
const REFETCH_MS = 150;
const MS10 = 0.01;
/** PageUp/PageDown and [ ] step on the time bar (no check points): one engine window step. */
const TIMEBAR_STEP_S = 30;
/** Full-band sample peak below this (-60 dBFS) is no audio; real GoPro gig audio on #012 never went below 0.015 in any 250 ms window. */
const SILENT_PEAK = 1e-3;

interface Props {
  project: Project;
  camera: Camera;
  recording: Recording;
  /** Optimistic while a nudge is queued, else the stored result. */
  sync: SyncResult | undefined;
  queue: NudgeQueueState | undefined;
  syncJob: Job | undefined;
  etaMin: number | null;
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

/** The check: this many seconds of music around the spot, over and over, with the picture playing along. */
const CHECK_S = 8;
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

/** The fit without the user's nudge: the master window stays put while a nudge moves the camera trace. */
const unnudged = (s: SyncResult): SyncResult => ({ ...s, nudge_s: 0 });

interface PointState {
  key: string;
  idx: number;
  masterT: number;
  visited: ReadonlySet<number>;
}

function initialPoint(sync: SyncResult | undefined, durationS: number): PointState {
  const key = pointKey(sync);
  if (sync && sync.windows.length) {
    const idx = defaultCheckPoint(sync.windows);
    return { key, idx, masterT: toMaster(unnudged(sync), sync.windows[idx].rec_t), visited: new Set([idx]) };
  }
  const masterT = Math.max(ZOOMS[0] / 2, sync && sync.status !== "manual_required" ? toMaster(sync, durationS / 2) : durationS / 2);
  return { key, idx: -1, masterT, visited: new Set() };
}

export default function SyncInspector(props: Props) {
  const { project, camera, recording: rec, sync, queue, syncJob, etaMin, readOnly, onNudge, refetch, upsertJob, headingRef, onFixing } = props;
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

  // ---- where we look: re-derived whenever a new fit lands (not on a nudge or an accept) ----
  const [pt, setPt] = useState<PointState>(() => initialPoint(sync, rec.duration_s));
  const pk = pointKey(sync);
  let point = pt;
  if (pt.key !== pk) {
    const fresh = initialPoint(sync, rec.duration_s);
    // A result without windows (an offset set by hand) keeps him on the moment he just aligned;
    // only a new fit with check points moves the view to its default point.
    point = sync && sync.windows.length ? fresh : { ...fresh, masterT: pt.masterT };
    setPt(point);
  }
  const { idx: pointIdx, masterT, visited } = point;
  const setMasterT = useCallback((t: number | ((cur: number) => number)) => setPt((p) => ({ ...p, masterT: typeof t === "function" ? t(p.masterT) : t })), []);
  const windows = useMemo(() => sync?.windows ?? [], [sync?.windows]);
  const res = useMemo(() => (sync ? residualsOf(sync) : []), [sync]);
  const selectPoint = useCallback(
    (i: number) => {
      if (!sync || !windows[i]) return;
      const t = toMaster(unnudged(sync), windows[i].rec_t);
      setPt((p) => ({ ...p, idx: i, masterT: t, visited: new Set([...p.visited, i]) }));
    },
    [sync, windows],
  );
  const [zoom, setZoom] = useState<Zoom>(ZOOMS[0]);
  const [pickedMode, setPickedMode] = useState<WaveMode | null>(chosenWaveMode);
  const mode: WaveMode = pickedMode ?? defaultWaveMode(zoom);
  const modeLabel = mode === "beats" ? "Beats" : "Waveform";
  const pickMode = useCallback((m: WaveMode) => {
    chooseWaveMode(m);
    setPickedMode(m);
  }, []);
  const mappedRecT = sync && stored !== "pending" && !needsOffset ? toRecording(sync, masterT) : masterT;

  // ---- line up by hand: the whole body for a camera with no audio, on M (or Fine-tune) for one with audio ----
  const [lineUp, setLineUp] = useState(false);
  const lineUpShown = needsOffset || lineUp;
  /** The guided fix: opens itself when the engine isn't sure, else only when asked for. */
  const fixShown = hasResult && !lineUpShown && (stored === "needs_review" || props.fixing);
  /** Everything for doing it by ear and by eye in detail: the waveform, the spots, the span, the numbers. */
  const [toolsWanted, setToolsOpen] = useState(false);
  const toolsOpen = toolsWanted && fixShown;
  const wavesShown = toolsOpen || lineUpShown;
  /** Room sound has no picture: its sound is drawn over the music's from the start, and the two play as one. */
  const isRoom = !!findRoom(project, camera.id);
  const checksByEar = isRoom && !wavesShown;
  /** what is drawn: the whole check for room sound, else the chosen span */
  const span = checksByEar ? CHECK_S : zoom;
  const win = windowAround(masterT, span);
  const ticks = useMemo(() => (span <= 0.25 && !isRoom ? frameTicks({ start: win.start, end: win.end }, fps) : []), [span, isRoom, win.start, win.end, fps]);
  /** No sound on this camera: leaving the flow is "Close", not "Back to listening". */
  const silentCamera = lacksAudioTrack(rec);
  const [typedOpen, setTypedOpen] = useState(false);
  /** The camera time stays on the recording. */
  const clampCam = (t: number) => Math.min(rec.duration_s, Math.max(0, t));
  const [camT, setCamT] = useState(() => clampCam(mappedRecT));
  const manualInput = useRef<HTMLInputElement>(null);
  const frameRecT = lineUpShown ? camT : mappedRecT;
  const [focusManual, setFocusManual] = useState(0);
  /** "Lined up." after a save here, until the next decision. */
  const [linedUp, setLinedUp] = useState(false);
  const openLineUp = useCallback(() => {
    if (!hasResult && !needsOffset) return;
    if (!lineUpShown) setCamT(clampCam(mappedRecT));
    setLineUp(true);
    // clampCam only reads rec.duration_s, fixed for this inspector (keyed by recording)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasResult, needsOffset, lineUpShown, mappedRecT]);
  /** M: the flow with its typed field open and focused. */
  const openManual = useCallback(() => {
    if (!hasResult && !needsOffset) return;
    openLineUp();
    setTypedOpen(true);
    setFocusManual((n) => n + 1);
  }, [hasResult, needsOffset, openLineUp]);
  useEffect(() => {
    if (focusManual) manualInput.current?.focus();
  }, [focusManual]);

  // ---- waveform --------------------------------------------------------------
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  const onWidth = useCallback((px: number) => setWidth(px > 0 ? px : FALLBACK_WIDTH), []);
  const [masterPeaks, setMasterPeaks] = useState<PeakSpan | null>(null);
  const [camPeaks, setCamPeaks] = useState<{ peaks: number[]; recStart: number; recEnd: number; mode: WaveMode; peakAbs: number | null } | null>(null);
  const [loadingMaster, setLoadingMaster] = useState(false);
  const [loadingCam, setLoadingCam] = useState(false);
  const [masterError, setMasterError] = useState(false);
  const [camError, setCamError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  /** Peaks (min/max pairs) or the onset envelope (one value per point) of the same window. */
  const fetchTrace = (source: string, start: number, end: number, points: number): Promise<{ data: number[]; peakAbs: number | null }> =>
    mode === "beats"
      ? api.getEnvelope(project.id, source, start, end, points).then((r) => ({ data: r.values, peakAbs: r.full_peak_abs }))
      : api.waveform(project.id, source, start, end, points).then((r) => ({ data: r.peaks, peakAbs: null }));
  const pts = (len: number) => Math.max(1, Math.min(4000, Math.round((width * len) / span)));

  const masterStart = Math.max(0, win.start);
  const masterEnd = Math.min(project.master_audio?.duration_s ?? win.end, win.end);
  useEffect(() => {
    if (!(wavesShown || isRoom) || !masterAvailable || masterEnd <= masterStart) {
      setMasterPeaks(null);
      return;
    }
    let live = true;
    setLoadingMaster(true);
    const t = setTimeout(() => {
      fetchTrace("master", masterStart, masterEnd, pts(masterEnd - masterStart)).then(
        (r) => {
          if (!live) return;
          setMasterPeaks({ peaks: r.data, masterStart, masterEnd, mode });
          setMasterError(false);
          setLoadingMaster(false);
        },
        () => {
          if (!live) return;
          setMasterError(true);
          setLoadingMaster(false);
        },
      );
    }, REFETCH_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // pts() follows width and zoom, which are dependencies
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, wavesShown, isRoom, masterAvailable, masterStart, masterEnd, width, span, mode, retryToken]);

  const range = (wavesShown || isRoom) && sync && hasResult ? cameraRange(sync, win, rec.duration_s) : null;
  const rangeKey = range ? `${range.recStart.toFixed(5)}|${range.recEnd.toFixed(5)}` : "";
  useEffect(() => {
    if (!range) {
      setCamPeaks(null);
      return;
    }
    let live = true;
    const { recStart, recEnd } = range;
    setLoadingCam(true);
    const t = setTimeout(() => {
      fetchTrace(rec.id, recStart, recEnd, pts(recEnd - recStart)).then(
        (r) => {
          if (!live) return;
          setCamPeaks({ peaks: r.data, recStart, recEnd, mode, peakAbs: r.peakAbs });
          setCamError(false);
          setLoadingCam(false);
        },
        () => {
          if (!live) return;
          setCamError(true);
          setLoadingCam(false);
        },
      );
    }, REFETCH_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // rangeKey stands for range: a nudge only refetches once the mapped range really moved
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, soundKey(rec), rangeKey, width, span, mode, retryToken]);

  const camSpan: PeakSpan | null =
    camPeaks && sync ? { peaks: camPeaks.peaks, masterStart: toMaster(sync, camPeaks.recStart), masterEnd: toMaster(sync, camPeaks.recEnd), mode: camPeaks.mode } : null;
  const camSilent =
    !!camPeaks && !loadingCam && (camPeaks.mode === "beats" && camPeaks.peakAbs !== null ? camPeaks.peakAbs < SILENT_PEAK : camPeaks.peaks.every((p) => Math.abs(p) < SILENT_PEAK));
  const noun = mode === "beats" ? "beats" : "waveform";
  const waveErrorText =
    masterError && camError
      ? `Couldn't load the ${noun}.`
      : masterError
        ? `Couldn't load the music's ${noun}.`
        : camError
          ? `Couldn't load the ${isRoom ? "room" : "camera"} ${noun}.`
          : null;

  // ---- audition: two engine-cut clips on one clock ----------------------------
  const player = useMemo(() => createAuditionPlayer(), []);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  // the playhead moves every frame: written straight to its element, never through state (no render per frame)
  const playheadEl = useRef<HTMLSpanElement>(null);
  const [auditionError, setAuditionError] = useState<string | null>(null);
  /** no preview yet, but its own files play */
  const original = !isRoom && !rec.proxy_path && playsOriginal(rec);
  const camClip = hasResult && (!!rec.proxy_path || original);
  // checking: the music alone in both ears, and the picture plays with it. More tools: music left, camera right.
  // lining up by hand: the music alone, so you hear the moment, not the old fit
  const checking = !wavesShown;
  const ranges = auditionRanges(camClip && sync && (toolsOpen || checksByEar) ? sync : null, masterT, checking ? CHECK_S : zoom);
  // lining up a room sound: either side can be heard on its own, to find the moment in both
  const [hearRoom, setHearRoom] = useState(false);
  const roomAlone = isRoom && lineUpShown && hearRoom;
  const spec: AuditionSpec = {
    masterUrl: roomAlone ? api.audioUrl(project.id, rec.id, camT, Math.min(rec.duration_s, camT + zoom)) : masterAvailable ? api.audioUrl(project.id, "master", ranges.master.start, ranges.master.end) : null,
    cameraUrl: ranges.camera ? api.audioUrl(project.id, rec.id, ranges.camera.start, ranges.camera.end) : null,
    loop: checking || loop,
    mix: isRoom,
    version: `${project.master_audio?.path ?? ""}|${soundKey(rec)}`,
  };
  const specKey = `${spec.version}|${spec.masterUrl}|${spec.cameraUrl}|${spec.loop}`;
  const specRef = useRef(spec);
  specRef.current = spec;
  const [settledKey, setSettledKey] = useState(specKey);
  useEffect(() => {
    const t = setTimeout(() => setSettledKey(specKey), REFETCH_MS);
    return () => clearTimeout(t);
  }, [specKey]);
  // nothing to check a picture against until there is one, and a sync to check
  const canAudition = !!spec.masterUrl && (!checking || camClip);
  const auditionReason = !project.master_audio ? "No music yet" : project.master_offline ? "The music is offline" : checking && !rec.proxy_path && !original ? "No preview yet" : null;
  const clipLen = ranges.master.end - ranges.master.start;

  const specLen = useRef(clipLen);
  specLen.current = clipLen;

  useEffect(() => () => player.dispose(), [player]);
  useEffect(() => {
    player.onEnded(() => {
      setPlaying(false);
      showPlayhead.current(null);
    });
  }, [player]);

  const { away = false } = props;
  useEffect(() => {
    if (away) setPlaying(false);
  }, [away]);

  /** Bumped to start the clip again from its beginning (after a move, so what changed is seen at once). */
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let live = true;
    player.start(specRef.current).catch(() => {
      if (!live) return;
      setPlaying(false);
      setAuditionError(`Couldn't play this. Check that the music and this ${isRoom ? "recorder" : "camera"}'s drive are connected.`);
    });
    let raf = 0;
    const tick = () => {
      const p = roomAloneRef.current ? null : player.position();
      showPlayhead.current(p === null ? null : p / Math.max(1e-6, specLen.current));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      live = false;
      cancelAnimationFrame(raf);
      player.stop();
      showPlayhead.current(null);
    };
  }, [playing, settledKey, again, player, isRoom]);
  // The playhead runs across the audition clip; map it onto the drawn window when they differ (zoomed in).
  const showPlayhead = useRef<(clipFrac: number | null) => void>(() => {});
  showPlayhead.current = (clipFrac) => {
    const el = playheadEl.current;
    if (!el) return;
    const frac = clipFrac === null ? null : (ranges.master.start + clipFrac * clipLen - win.start) / (win.end - win.start);
    const on = frac !== null && frac >= 0 && frac <= 1;
    el.hidden = !on;
    if (on) el.style.left = `${frac * 100}%`;
  };

  const roomAloneRef = useRef(roomAlone);
  roomAloneRef.current = roomAlone;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const toggleAudition = useCallback(() => {
    if (!canAudition) return;
    // Create/resume the AudioContext here, inside the click or keydown: WebKit leaves a context
    // created later (after the clips load) suspended.
    if (!playingRef.current) player.prime();
    setAuditionError(null);
    setPlaying((p) => !p);
  }, [canAudition, player]);
  /** Lining up by ear: play the room's side or the music's; the one that is playing stops. */
  const hearSide = (room: boolean) => {
    const same = hearRoom === room;
    setHearRoom(room);
    setAuditionError(null);
    if (playing && same) return setPlaying(false);
    player.prime();
    setPlaying(true);
  };
  /** From the clip's start, now: after a move or at another spot. */
  const playAgain = useCallback(() => {
    if (!canAudition) return;
    player.prime();
    setAuditionError(null);
    setPlaying(true);
    setAgain((n) => n + 1);
  }, [canAudition, player]);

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
    [canNudge, sync, onNudge, onFixing, say, camera.label, fps],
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
  }, [canAccept, project.id, rec.id, refetch, say, camera.label, onFixing]);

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
    [project.id, rec.id, refetch, say, camera.label, onFixing],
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
  }, [frame, setMasterT]);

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
                {etaMin != null && <span className="muted">{` ${leftText(etaMin)}`}</span>}
              </p>
              <ProgressBar pct={runningPct(syncJob?.progress ?? 0)} label={`Sync progress for ${camera.label}, this recording`} />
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
