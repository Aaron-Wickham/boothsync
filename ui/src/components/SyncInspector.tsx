import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api, ApiError } from "../api/client";
import type { Camera, Fps, Job, Project, Recording, SyncResult } from "../api/types";
import { createAuditionPlayer, type AuditionSpec } from "../lib/audition";
import { describeError, jobErrorReason, plainJobError } from "../lib/errors";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { checkedByUser, openWarn, placedByClock, reasonText } from "../lib/reasons";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { statusDot, syncStatusLabel } from "../lib/status";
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
import { roleLabel as presetRoleLabel } from "../lib/cameraOptions";
import { formatTimecode } from "../lib/timecode";
import ConfirmDialog from "./ConfirmDialog";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { MenuButton } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { Disclosure, Panel } from "../ui/Panel";
import { Section } from "../ui/Section";
import { StatusDot } from "../ui/StatusDot";
import LineUpByHand, { plainTime } from "./ManualOffset";
import RecSuffix from "./RecSuffix";
import ProxyFrame from "./ProxyFrame";
import { chooseWaveMode, chosenWaveMode, defaultWaveMode, type WaveMode } from "../lib/waveMode";
import Waveform, { type PeakSpan } from "./Waveform";
import SyncDetails from "./SyncDetails";
import SyncFineTune, { ZOOM_LABEL } from "./SyncFineTune";

const FALLBACK_WIDTH = 800;
/** "23:17.9", or "1:02:17.9" past an hour: the time in the music to a tenth, for the caption under the picture. */
const shortTime = (t: number) => plainTime(Math.round(t * 10) / 10).replace(/\d\d$/, "");
/** Debounce for refetching peaks and audition clips after a nudge, zoom or resize. */
const REFETCH_MS = 150;
/** seconds: a recording shorter than this is a "short clip" (a camera restart), placed by its clock */
const SHORT_CLIP_S = 10;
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
  onNudge: (delta: number) => void;
  onRetryNudge: () => void;
  onDismissNudge: () => void;
  refetch: () => Promise<Project | null>;
  upsertJob: (job: Job) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** The next recording that needs a listen or lining up ("Camera · file"), for the Accepted notice. */
  next: { id: string; label: string } | null;
  onNext: (id: string) => void;
  /** How Continue to Drops would go now: straight on, through the soft gate, or blocked (with the strip's reason). */
  continueMode: "go" | "gate" | "blocked";
  continueReason: string;
}

/**
 * Where Space means "audition": nothing focused, the table, the check-point strip, the waveform, and
 * the controls marked `data-space="audition"` (nudge, zoom, mark and step buttons, Audition, Loop).
 * Everywhere else (Try again, Undo, Sync again, Continue, dialogs, text fields) Space keeps its own meaning.
 */
const spaceAuditions = (t: EventTarget | null) => {
  if (!(t instanceof Element) || t === document.body || t === document.documentElement) return true;
  if (t.closest("input, textarea, select, summary")) return false;
  return !!t.closest('.sync-table, [role="listbox"], .waveform, [data-space="audition"]');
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
  const { project, camera, recording: rec, sync, queue, syncJob, etaMin, readOnly, onNudge, refetch, upsertJob, headingRef } = props;
  const fps: Fps = useMemo(() => project.settings.fps ?? { num: 30, den: 1 }, [project.settings.fps]);
  const frame = frameOf(fps);
  const status = rowStatus(sync, syncJob);
  const running = syncJob?.status === "running" || syncJob?.status === "queued";
  const stored = sync?.status;
  const hasResult = stored === "ok" || stored === "needs_review" || stored === "manual";
  const fitted = stored === "ok" || stored === "needs_review";
  const needsOffset = stored === "manual_required";
  const role = presetRoleLabel(camera.role);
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
  const win = windowAround(masterT, zoom);
  const [pickedMode, setPickedMode] = useState<WaveMode | null>(chosenWaveMode);
  const mode: WaveMode = pickedMode ?? defaultWaveMode(zoom);
  const modeLabel = mode === "beats" ? "Beats" : "Waveform";
  const pickMode = useCallback((m: WaveMode) => {
    chooseWaveMode(m);
    setPickedMode(m);
  }, []);
  const ticks = useMemo(() => (zoom <= 0.25 ? frameTicks({ start: win.start, end: win.end }, fps) : []), [zoom, win.start, win.end, fps]);
  const mappedRecT = sync && stored !== "pending" && !needsOffset ? toRecording(sync, masterT) : masterT;

  // ---- line up by hand: the whole body for a camera with no audio, on M (or Fine-tune) for one with audio ----
  const [lineUp, setLineUp] = useState(false);
  const lineUpShown = needsOffset || lineUp;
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
  const pts = (span: number) => Math.max(1, Math.min(4000, Math.round((width * span) / zoom)));

  const masterStart = Math.max(0, win.start);
  const masterEnd = Math.min(project.master_audio?.duration_s ?? win.end, win.end);
  useEffect(() => {
    if (!masterAvailable || masterEnd <= masterStart) {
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
  }, [project.id, masterAvailable, masterStart, masterEnd, width, zoom, mode, retryToken]);

  const range = sync && hasResult ? cameraRange(sync, win, rec.duration_s) : null;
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
  }, [project.id, rec.id, rangeKey, width, zoom, mode, retryToken]);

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
          ? `Couldn't load the camera ${noun}.`
          : null;

  // ---- audition: two engine-cut clips on one clock ----------------------------
  const player = useMemo(() => createAuditionPlayer(), []);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  // the playhead moves every frame: written straight to its element, never through state (no render per frame)
  const playheadEl = useRef<HTMLSpanElement>(null);
  const [auditionError, setAuditionError] = useState<string | null>(null);
  const camClip = hasResult && !!rec.proxy_path;
  // lining up by hand: the master alone, so you hear the moment, not the old fit
  const ranges = auditionRanges(camClip && sync && !lineUpShown ? sync : null, masterT, zoom);
  const spec: AuditionSpec = {
    masterUrl: masterAvailable ? api.audioUrl(project.id, "master", ranges.master.start, ranges.master.end) : null,
    cameraUrl: ranges.camera ? api.audioUrl(project.id, rec.id, ranges.camera.start, ranges.camera.end) : null,
    loop,
  };
  const specKey = `${spec.masterUrl}|${spec.cameraUrl}|${spec.loop}`;
  const specRef = useRef(spec);
  specRef.current = spec;
  const [settledKey, setSettledKey] = useState(specKey);
  useEffect(() => {
    const t = setTimeout(() => setSettledKey(specKey), REFETCH_MS);
    return () => clearTimeout(t);
  }, [specKey]);
  const canAudition = !!spec.masterUrl;
  const auditionReason = !project.master_audio ? "No music yet" : project.master_offline ? "The music is offline" : null;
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

  useEffect(() => {
    if (!playing) return;
    let live = true;
    player.start(specRef.current).catch(() => {
      if (!live) return;
      setPlaying(false);
      setAuditionError("Couldn't play this. Check that the music and this camera's drive are connected.");
    });
    let raf = 0;
    const tick = () => {
      const p = player.position();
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
  }, [playing, settledKey, player]);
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
      onNudge(delta);
      say(`${camera.label}: ${movedText(sync.nudge_s + delta, fps)}`);
    },
    [canNudge, sync, onNudge, say, camera.label, fps],
  );
  const resetNudge = useCallback(() => {
    if (sync && Math.abs(sync.nudge_s) > 5e-7) nudge(-sync.nudge_s);
  }, [sync, nudge]);

  const busyQueue = queueBusy(queue);
  const [accepting, setAccepting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Undone here: "Back to Needs a listen." until the next accept. */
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
      say(`${camera.label} accepted as synced.`);
    } catch (e) {
      setActionError(describeError(e, "Couldn't accept this sync. Try again."));
    } finally {
      acceptingRef.current = false;
      setAccepting(false);
    }
  }, [canAccept, project.id, rec.id, refetch, say, camera.label]);

  const [undoing, setUndoing] = useState(false);
  const undo = async () => {
    setUndoing(true);
    setActionError(null);
    try {
      await api.unacceptSync(project.id, rec.id);
      await refetch();
      setUndone(true);
      say(`${camera.label} back to Needs a listen.`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "not_undoable") {
        // something else was decided since: the stored result no longer offers Undo
        setUndoGone(true);
        await refetch().catch(() => null);
      } else setActionError(describeError(e, "Couldn't undo the accept. Try again.", { plainOnly: true }));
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
      say(`${camera.label} lined up.`);
    },
    [project.id, rec.id, refetch, say, camera.label],
  );

  // ---- keys ------------------------------------------------------------------
  const keys = useRef({ mode, pickMode, selectPoint, nudge, resetNudge, accept, toggleAudition, openManual, pointIdx, windows, lineUpShown, canListen: !silentCamera && !needsOffset, say });
  keys.current = { mode, pickMode, selectPoint, nudge, resetNudge, accept, toggleAudition, openManual, pointIdx, windows, lineUpShown, canListen: !silentCamera && !needsOffset, say };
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
      if (e.key === "Enter" && e.shiftKey) {
        // only where he is looking: a stray ⇧↵ in the table must not accept a row
        if (e.target instanceof Element && sectionRef.current?.contains(e.target)) {
          e.preventDefault();
          // Accept is hidden while lining up by hand: ⇧↵ must not accept the fit behind it
          // (a silent camera or one that must be lined up has no listening to go back to)
          if (k.lineUpShown) k.say(k.canListen ? "Go back to listening to accept." : "Nothing to accept here.");
          else void k.accept();
        }
      } else if (e.key === " " && spaceAuditions(e.target)) {
        // also on a just-clicked nudge button or the strip: Space means listen, never "press again"
        e.preventDefault();
        swallowSpaceUp = true;
        k.toggleAudition();
      } else if (e.code === "KeyZ") {
        e.preventDefault();
        setZoom((z) => cycleZoom(z, e.shiftKey ? -1 : 1));
      } else if (e.code === "KeyB" && !e.shiftKey) {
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
  const showResultBody = hasResult || needsOffset;
  const failedJob = syncJob?.status === "failed" ? syncJob : null;
  const warnReason = openWarn(sync);
  const acceptedView = stored === "ok" && !!sync?.pre_accept;
  const canUndo = acceptedView && !busyQueue && !locked;
  // a synced row points on: accent "Next to review", or Continue when it would go straight on
  const showNext = (stored === "ok" || stored === "manual") && !failedJob && !lineUpShown;
  const details: [string, string][] = [
    ...(fitted && sync ? detailsRows(sync, rec.duration_s, fps) : stored === "manual" ? [["In numbers", `Start ${offsetText(effective)}`] as [string, string]] : []),
    ...(showResultBody ? [["Listening span", `${offsetText(win.start)} – ${offsetText(win.end)} (music)`] as [string, string]] : []),
  ];

  // how sure the engine is, for a fitted result that isn't a placement by hand
  const sure = fitted && sync && (stored === "ok" || stored === "needs_review") ? Math.round(sync.confidence * 100) : null;
  // a fine result that was placed from the camera's clock, not matched by sound, and that nobody has decided on
  const byClock = status === "ok" && placedByClock(sync) && (sync?.decision_rev ?? 0) === 0;
  // a sync without its files can only fail, and a failed job reads "couldn't sync" on a good row
  const rerunOffline = project.master_audio && project.master_offline ? "The music is offline. Connect its drive." : rec.offline ? "This recording is offline. Connect its drive." : null;
  const menuItems = [
    // while lining up by hand there are no moves to reset
    ...(lineUpShown ? [] : [{ label: "Reset my moves", disabled: !(canNudge && hasNudge), onSelect: resetNudge }]),
    ...(lineUpShown ? [] : [{ label: "Line up by hand", disabled: locked, onSelect: openLineUp }]),
    ...(needsOffset ? [] : [{ label: rerunning ? "Starting…" : "Sync this recording again…", disabled: locked || rerunning || !!rerunOffline || !project.master_audio, hint: rerunOffline ?? undefined, onSelect: askRerun }]),
  ];

  const statusLine = byClock ? (
    // placed from the camera's clock (a clip too short to match by sound): said plainly, never a confident green
    <p className="sync-status" title="Too short to line up by sound: it sits where the camera's clock puts it, after the recording before it.">
      <StatusDot kind="offline" />
      {rec.duration_s < SHORT_CLIP_S ? "Short clip · placed by camera clock" : "Placed by camera clock"}
    </p>
  ) : (
    <p className="sync-status">
      <StatusDot kind={statusDot(status)} />
      <span>
        {syncStatusLabel(status)}
        {sure !== null && <span className="muted">{` · ${sure}% sure`}</span>}
      </span>
      {rec.offline && <Badge tone="offline">Offline</Badge>}
    </p>
  );

  const frameView = (
    <ProxyFrame
      src={rec.proxy_path ? api.proxyUrl(project.id, rec.id) : null}
      recT={frameRecT}
      durationS={rec.duration_s}
      frameS={frame}
      // lining up by hand needs the exact frame; listening needs one readable time (timecode on hover)
      caption={lineUpShown ? `Camera ${plainTime(camT)}` : `Music ${shortTime(masterT)}`}
      captionTitle={lineUpShown ? undefined : `Music timecode ${formatTimecode(Math.max(0, masterT), fps)}`}
      label={`${camera.label} frame`}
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
          <span className="muted">No camera audio in this window</span>
        </div>
      )}
    </div>
  );

  const acceptButton = (
    <Button variant="primary" className="sync-accept" title="Accept as synced (⇧↵)" disabled={!canAccept} onClick={() => void accept()}>
      {accepting ? "Accepting…" : "Accept as synced"}
    </Button>
  );

  return (
    <div ref={sectionRef} className={`inspector${running ? " dim-result" : ""}`}>
      <Panel
        title={`${camera.label} · ${role}`}
        label={`Inspector, ${camera.label}`}
        titleRef={headingRef}
        count={
          camera.recordings.length > 1 ? (
            <>
              {label.name}
              {label.suffix && (
                <>
                  {" "}
                  <RecSuffix suffix={label.suffix} />
                </>
              )}
            </>
          ) : undefined
        }
        actions={showResultBody && menuItems.length > 0 && <MenuButton label="Recording actions" trigger="more" items={menuItems} />}
      >
      <div className="sync-body">
        {running && (
          <Notice tone="info" role="status">
            <span title={hasResult ? "Syncing this recording. The last result is shown dimmed." : "Syncing. Results appear here as each recording finishes."}>
              {`Syncing…${etaMin != null ? ` · ~${Math.max(1, Math.round(etaMin))} min` : ""}`}
              <span className="sr-only">{hasResult ? " The last result is shown dimmed." : " Results appear here as each recording finishes."}</span>
            </span>
          </Notice>
        )}
        {failedJob && (
          <Notice
            tone="error"
            role="alert"
            action={
              // the row's one accent action, unless its old result can still be accepted
              <Button variant={stored === "needs_review" || lineUpShown ? "secondary" : "primary"} disabled={readOnly || rerunning || !!rerunOffline} onClick={() => void rerun()}>
                {rerunning ? "Starting…" : "Try again"}
              </Button>
            }
          >
            <p>{plainJobError("sync", failedJob.error, camera.label)}</p>
            {rerunOffline && <p className="muted">{rerunOffline}</p>}
            <Disclosure title="Details">
              <p>{jobErrorReason(failedJob.error)}</p>
              {failedJob.error && <pre className="mono">{failedJob.error}</pre>}
            </Disclosure>
          </Notice>
        )}
        {!running && stored === undefined && !failedJob && (
          <Notice
            tone="info"
            action={{ label: rerunning ? "Starting…" : "Sync this recording", disabled: readOnly || rerunning || !!rerunOffline || !project.master_audio, onClick: () => void rerun() }}
          >
            {rerunOffline ?? "Not synced yet."}
          </Notice>
        )}

        {showResultBody && (
          <>
            {lineUpShown ? (
              <LineUpByHand
                cameraLabel={camera.label}
                replacesFit={fitted}
                current={stored === "manual" && sync ? effective : null}
                fps={fps}
                frame={frameView}
                masterView={waveView}
                camT={camT}
                camDurationS={rec.duration_s}
                onCamT={setCamT}
                masterT={masterT}
                masterDurationS={Math.max(project.master_audio?.duration_s ?? rec.duration_s, masterT)}
                onMasterT={setMasterT}
                playing={playing}
                canPlay={canAudition}
                onPlay={toggleAudition}
                disabled={locked}
                onSave={saveManual}
                inputRef={manualInput}
                typedOpen={typedOpen}
                onTypedOpen={setTypedOpen}
                playReason={auditionReason}
                playError={auditionError}
                onBack={needsOffset ? null : { label: silentCamera ? "Close" : "Back to listening", onClick: () => setLineUp(false) }}
              />
            ) : (
              <>
                <div className="inspector-top">
                  {frameView}
                  <div className="sync-control">
                    <div className="stack-tight">
                      {statusLine}
                      {hasResult && <p className="t-label">{`Starts ${startsText(effective).replace(/^With/, "with")}`}</p>}
                    </div>
                    {stored === "needs_review" && !running && (
                      <p className="how-to" title="Press Space to hear the music (left ear) and this camera (right ear). If they sound like one, accept.">
                        {warnReason && <span className="how-to-reason">{`${reasonText(warnReason, project)}.`}</span>} <span aria-hidden="true">Listen, then accept.</span>
                        <span className="sr-only">Press Space to hear the music (left ear) and this camera (right ear). If they sound like one, accept.</span>
                      </p>
                    )}
                    <div className="row wrap audition">
                      <Button size="sm" className="sync-listen" data-space="audition" aria-pressed={playing} title="Play (Space)" disabled={!canAudition} onClick={toggleAudition}>
                        <Icon name={playing ? "stop" : "play"} /> {playing ? "Stop" : "Play"}
                      </Button>
                      {auditionReason ? <span className="muted">{auditionReason}</span> : null}
                    </div>
                    {auditionError && (
                      <p className="field-error" role="alert">
                        {auditionError}
                      </p>
                    )}
                    {hasResult && sync && (
                      <div className="stack-tight">
                        <div className="row wrap" role="group" aria-label="Move this camera one frame">
                          <Button size="sm" data-space="audition" title="One frame earlier (⌥←), or drag the line on the waveform" disabled={!canNudge} onClick={() => nudge(-frame)}>
                            <Icon name="chevronLeft" /> Earlier
                          </Button>
                          <Button size="sm" data-space="audition" title="One frame later (⌥→), or drag the line on the waveform" disabled={!canNudge} onClick={() => nudge(frame)}>
                            Later <Icon name="chevronRight" />
                          </Button>
                        </div>
                        {Math.abs(sync.nudge_s) >= 5e-4 && <span className="t-caption moved-line">{movedText(sync.nudge_s, fps)}</span>}
                      </div>
                    )}
                    {stored === "needs_review" && (
                      <div className="stack-tight">
                        {acceptButton}
                        {busyQueue && <span className="t-caption">Waiting for your move to save</span>}
                      </div>
                    )}
                  </div>
                </div>

                {waveView}
              </>
            )}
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

            {acceptedView && (
              <Notice tone="info" role="status" action={canUndo ? { label: undoing ? "Undoing…" : "Undo", disabled: undoing, onClick: () => void undo() } : undefined}>
                Accepted as synced.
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
            {showNext && (props.next || (props.continueMode !== "go" && props.continueReason)) && (
              <div className="row next-up">
                {props.next ? (
                  <Button variant="primary" onClick={() => props.onNext(props.next!.id)}>
                    {`Next to review: ${props.next.label}`} <Icon name="chevronRight" />
                  </Button>
                ) : (
                  // nothing left to review: the header's Continue to Drops is the one way on, so no copy here
                  props.continueMode !== "go" && props.continueReason && <span className="muted">{props.continueReason}</span>
                )}
              </div>
            )}
            {undone && stored === "needs_review" && (
              <Notice tone="info" role="status">
                Back to Needs a listen.
              </Notice>
            )}

            {actionError && (
              <p className="field-error" role="alert">
                {actionError}
              </p>
            )}

            {/* folded while the recording is fine and while lining up by hand; open when it needs a listen */}
            <Section key={lineUpShown ? "hand" : "listen"} title="Adjust by hand" collapsible defaultOpen={!lineUpShown && (stored === "needs_review" || !!failedJob)}>
            <SyncFineTune
              windows={sync ? windows : []}
              residuals={res}
              frameS={frame}
              durationS={rec.duration_s}
              pointIdx={pointIdx}
              visited={visited}
              onSelectPoint={selectPoint}
              timeBar={{ value: Math.max(0, mappedRecT), bigStep: TIMEBAR_STEP_S, onPick: (t) => setMasterT(sync && !needsOffset ? toMaster(sync, t) : t) }}
              mode={mode}
              onMode={pickMode}
              zoom={zoom}
              onZoom={setZoom}
              loop={loop}
              onLoop={() => setLoop((l) => !l)}
            />
            </Section>
            <SyncDetails project={project} reasons={orderedReasons} checked={checked} decided={stored === "ok" || stored === "manual"} rows={details} />
          </>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
      </Panel>

      {confirmRerun && (
        <ConfirmDialog
          title="Sync this recording again?"
          confirmLabel="Sync again"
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
