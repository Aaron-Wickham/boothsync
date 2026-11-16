import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { Camera, Fps, Job, Project, Recording, SyncResult } from "../api/types";
import { createAuditionPlayer, type AuditionSpec } from "../lib/audition";
import { describeError } from "../lib/errors";
import { isTyping, modalOpen } from "../lib/shortcuts";
import { statusClass, statusLabel } from "../lib/status";
import { toMaster, toRecording } from "../lib/syncMap";
import {
  cameraRange,
  defaultCheckPoint,
  fileStem,
  frameS as frameOf,
  nudgeText,
  residuals as residualsOf,
  rowStatus,
  WINDOW_LEN_S,
  windowAround,
  type NudgeQueueState,
} from "../lib/syncReview";
import { formatOffset } from "../lib/timecode";
import { ROLES } from "./CameraCard";
import CheckPointStrip, { TimeBar } from "./CheckPointStrip";
import ConfirmDialog from "./ConfirmDialog";
import ManualOffset from "./ManualOffset";
import ProxyFrame from "./ProxyFrame";
import Waveform, { type PeakSpan } from "./Waveform";

const FALLBACK_WIDTH = 800;
const CAMERA_REFETCH_MS = 150;
const MS10 = 0.01;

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
}

const isControl = (t: EventTarget | null) =>
  t instanceof HTMLElement && !!t.closest('button, a, input, select, textarea, summary, [role="listbox"], [role="slider"], [role="option"]');

/** The fit without the user's nudge: the master window stays put while a nudge moves the camera trace. */
const unnudged = (s: SyncResult): SyncResult => ({ ...s, nudge_s: 0 });

function initialMasterT(sync: SyncResult | undefined, durationS: number): { idx: number; masterT: number } {
  if (sync && sync.windows.length) {
    const idx = defaultCheckPoint(sync.windows);
    return { idx, masterT: toMaster(unnudged(sync), sync.windows[idx].rec_t) };
  }
  return { idx: -1, masterT: Math.max(WINDOW_LEN_S / 2, sync ? toMaster(sync, durationS / 2) : durationS / 2) };
}

export default function SyncInspector(props: Props) {
  const { project, camera, recording: rec, sync, queue, syncJob, etaMin, readOnly, onNudge, refetch, upsertJob, headingRef } = props;
  const fps: Fps = project.settings.fps ?? { num: 30, den: 1 };
  const frame = frameOf(fps);
  const status = rowStatus(sync, syncJob);
  const running = syncJob?.status === "running" || syncJob?.status === "queued";
  const stored = sync?.status;
  const hasResult = stored === "ok" || stored === "needs_review" || stored === "manual";
  const needsOffset = stored === "manual_required";
  const role = ROLES.find(([v]) => v === camera.role)?.[1] ?? camera.role;
  const file = fileStem(rec.files[0] ?? rec.id);
  const masterAvailable = !!project.master_audio && !project.master_offline;
  const locked = readOnly || running;

  // ---- where we look ---------------------------------------------------------
  const [initial] = useState(() => initialMasterT(sync, rec.duration_s));
  const [pointIdx, setPointIdx] = useState(initial.idx);
  const [masterT, setMasterT] = useState(initial.masterT);
  const windows = useMemo(() => sync?.windows ?? [], [sync?.windows]);
  const res = useMemo(() => (sync ? residualsOf(sync) : []), [sync]);
  const selectPoint = useCallback(
    (i: number) => {
      if (!sync || !windows[i]) return;
      setPointIdx(i);
      setMasterT(toMaster(unnudged(sync), windows[i].rec_t));
    },
    [sync, windows],
  );
  const win = windowAround(masterT);
  const mappedRecT = sync && stored !== "pending" ? toRecording(sync, masterT) : masterT;

  // ---- manual offset ---------------------------------------------------------
  const [manualOpen, setManualOpen] = useState(needsOffset);
  const [camT, setCamT] = useState(Math.max(0, mappedRecT));
  const manualInput = useRef<HTMLInputElement>(null);
  const showCamT = needsOffset || manualOpen;
  const frameRecT = showCamT ? camT : mappedRecT;
  const [focusManual, setFocusManual] = useState(0);
  const openManual = useCallback(() => {
    setManualOpen(true);
    setCamT(Math.max(0, mappedRecT));
    setFocusManual((n) => n + 1);
  }, [mappedRecT]);
  useEffect(() => {
    if (focusManual) manualInput.current?.focus();
  }, [focusManual]);

  // ---- waveform --------------------------------------------------------------
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  const onWidth = useCallback((px: number) => setWidth(px > 0 ? px : FALLBACK_WIDTH), []);
  const [masterPeaks, setMasterPeaks] = useState<PeakSpan | null>(null);
  const [camPeaks, setCamPeaks] = useState<{ peaks: number[]; recStart: number; recEnd: number } | null>(null);
  const [loadingMaster, setLoadingMaster] = useState(false);
  const [loadingCam, setLoadingCam] = useState(false);
  const [waveError, setWaveError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const pts = (span: number) => Math.max(1, Math.min(4000, Math.round((width * span) / WINDOW_LEN_S)));

  useEffect(() => {
    if (!masterAvailable) return;
    let live = true;
    const start = Math.max(0, win.start);
    const end = Math.min(project.master_audio?.duration_s ?? win.end, win.end);
    if (end <= start) {
      setMasterPeaks(null);
      return;
    }
    setLoadingMaster(true);
    api.waveform(project.id, "master", start, end, pts(end - start)).then(
      (r) => {
        if (!live) return;
        setMasterPeaks({ peaks: r.peaks, masterStart: start, masterEnd: end });
        setLoadingMaster(false);
      },
      () => {
        if (!live) return;
        setWaveError(true);
        setLoadingMaster(false);
      },
    );
    return () => {
      live = false;
    };
    // pts() follows width, which is a dependency
  }, [project.id, masterAvailable, win.start, win.end, width, retryToken]);

  const range = sync && hasResult ? cameraRange(sync, win, rec.duration_s) : null;
  const rangeKey = range ? `${range.recStart.toFixed(4)}|${range.recEnd.toFixed(4)}` : "";
  useEffect(() => {
    if (!range) {
      setCamPeaks(null);
      return;
    }
    let live = true;
    const { recStart, recEnd } = range;
    setLoadingCam(true);
    const t = setTimeout(() => {
      api.waveform(project.id, rec.id, recStart, recEnd, pts(recEnd - recStart)).then(
        (r) => {
          if (!live) return;
          setCamPeaks({ peaks: r.peaks, recStart, recEnd });
          setLoadingCam(false);
        },
        () => {
          if (!live) return;
          setWaveError(true);
          setLoadingCam(false);
        },
      );
    }, CAMERA_REFETCH_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // rangeKey stands for range: a nudge only refetches once the mapped range really moved
  }, [project.id, rec.id, rangeKey, width, retryToken]);

  const camSpan: PeakSpan | null =
    camPeaks && sync ? { peaks: camPeaks.peaks, masterStart: toMaster(sync, camPeaks.recStart), masterEnd: toMaster(sync, camPeaks.recEnd) } : null;

  // ---- audition --------------------------------------------------------------
  const player = useMemo(() => createAuditionPlayer(), []);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [auditionError, setAuditionError] = useState<string | null>(null);
  const cameraUrl = rec.proxy_path && !needsOffset ? api.proxyUrl(project.id, rec.id) : null;
  const spec: AuditionSpec = {
    masterUrl: masterAvailable ? api.masterUrl(project.id) : null,
    cameraUrl,
    masterStart: win.start,
    cameraStart: sync && !needsOffset ? toRecording(sync, win.start) : 0,
    duration: WINDOW_LEN_S,
    loop,
  };
  const specKey = `${spec.masterStart}|${spec.cameraStart}|${spec.loop}`;
  const canAudition = !!spec.masterUrl;
  const auditionReason = !project.master_audio ? "No master audio yet" : project.master_offline ? "Master audio is offline" : null;

  useEffect(() => () => player.dispose(), [player]);
  useEffect(() => {
    player.onEnded(() => {
      setPlaying(false);
      setPlayhead(null);
    });
  }, [player]);

  const specRef = useRef(spec);
  specRef.current = spec;
  useEffect(() => {
    if (!playing) return;
    let live = true;
    player.start(specRef.current).catch(() => {
      if (!live) return;
      setPlaying(false);
      setAuditionError("Couldn't play the audition. Check that the master and the proxy are reachable.");
    });
    let raf = 0;
    const loopFn = () => {
      const p = player.position();
      setPlayhead(p === null ? null : p / WINDOW_LEN_S);
      raf = requestAnimationFrame(loopFn);
    };
    raf = requestAnimationFrame(loopFn);
    return () => {
      live = false;
      cancelAnimationFrame(raf);
      player.stop();
      setPlayhead(null);
    };
  }, [playing, specKey, player]);

  const toggleAudition = useCallback(() => {
    if (!canAudition) return;
    setAuditionError(null);
    setPlaying((p) => !p);
  }, [canAudition]);

  // ---- mutations -------------------------------------------------------------
  const [announce, setAnnounce] = useState("");
  const say = useCallback((text: string) => setAnnounce((cur) => (cur === text ? `${text}​` : text)), []);
  const canNudge = !locked && hasResult;
  const nudge = useCallback(
    (delta: number) => {
      if (!canNudge || !sync) return;
      onNudge(delta);
      say(`${camera.label} offset ${formatOffset(sync.offset_s + sync.nudge_s + delta)}`);
    },
    [canNudge, sync, onNudge, say, camera.label],
  );
  const resetNudge = useCallback(() => {
    if (sync && Math.abs(sync.nudge_s) > 5e-7) nudge(-sync.nudge_s);
  }, [sync, nudge]);

  const [accepting, setAccepting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const accept = useCallback(async () => {
    if (stored !== "needs_review" || locked || accepting) return;
    setAccepting(true);
    setActionError(null);
    try {
      await api.acceptSync(project.id, rec.id);
      await refetch();
      say(`${camera.label} accepted as synced.`);
    } catch (e) {
      setActionError(describeError(e, "Couldn't accept this sync. Try again."));
    } finally {
      setAccepting(false);
    }
  }, [stored, locked, accepting, project.id, rec.id, refetch, say, camera.label]);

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
      say(`${camera.label} offset set to ${formatOffset(offset)}.`);
    },
    [project.id, rec.id, refetch, say, camera.label],
  );

  // ---- keys ------------------------------------------------------------------
  const keys = useRef({ selectPoint, nudge, resetNudge, accept, toggleAudition, openManual, pointIdx, windows, masterT, durationS: rec.duration_s, sync });
  keys.current = { selectPoint, nudge, resetNudge, accept, toggleAudition, openManual, pointIdx, windows, masterT, durationS: rec.duration_s, sync };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modalOpen() || isTyping(e.target)) return;
      const k = keys.current;
      if (e.altKey && !e.metaKey && !e.ctrlKey) {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const sign = e.key === "ArrowRight" ? 1 : -1;
          k.nudge(sign * (e.shiftKey ? MS10 : frame));
        } else if (e.code === "Digit0") {
          e.preventDefault();
          k.resetNudge();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      if (e.key === "Enter" && e.shiftKey) {
        e.preventDefault();
        void k.accept();
      } else if (e.key === "]" || e.key === "[") {
        e.preventDefault();
        const step = e.key === "]" ? 1 : -1;
        if (k.windows.length) k.selectPoint(Math.max(0, Math.min(k.windows.length - 1, k.pointIdx + step)));
        else setMasterT((t) => Math.max(0, t + step * 30));
      } else if (e.key === " " && !isControl(e.target)) {
        e.preventDefault();
        k.toggleAudition();
      } else if ((e.key === "m" || e.key === "M") && !e.altKey) {
        e.preventDefault();
        k.openManual();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [frame]);

  // ---- render ----------------------------------------------------------------
  const effective = sync ? sync.offset_s + sync.nudge_s : 0;
  const nudgeBtns: [number, string, string][] = [
    [-MS10, "−10 ms", "back 10 ms"],
    [-frame, "−1 f", "back 1 frame"],
    [frame, "+1 f", "forward 1 frame"],
    [MS10, "+10 ms", "forward 10 ms"],
  ];
  const showResultBody = hasResult || needsOffset;

  return (
    <section className={`panel inspector${running ? " dim-result" : ""}`} aria-label={`Inspector, ${camera.label}`}>
      <div className="panel-head">
        <h2 ref={headingRef} tabIndex={-1}>
          {camera.label} · {role}
        </h2>
        <span className="mono muted">
          {file}
          {rec.files.length > 1 && ` +${rec.files.length - 1}`}
        </span>
        <span className={`badge ${statusClass(status)}`}>{statusLabel(status)}</span>
        {rec.offline && <span className="badge offline">Offline</span>}
      </div>

      <div className="panel-body stack">
        {running && (
          <div className="notice" role="status">
            <span className="grow">
              {hasResult ? "Sync is running for this recording. The last result is shown dimmed." : "Sync is running. Results appear here as each recording finishes."}
              {etaMin != null && ` ~${etaMin} min left.`}
            </span>
          </div>
        )}
        {syncJob?.status === "failed" && (
          <div className="notice error" role="alert">
            <span className="grow">{`Sync failed: ${syncJob.error?.split("\n")[0] ?? "no detail"}`}</span>
            <button type="button" className="btn" disabled={readOnly || rerunning} onClick={() => void rerun()}>
              {rerunning ? "Starting…" : "Re-run this recording"}
            </button>
          </div>
        )}
        {!running && stored === undefined && syncJob?.status !== "failed" && (
          <div className="notice">
            <span className="grow">Not synced yet.</span>
            <button type="button" className="btn" disabled={readOnly || rerunning || !project.master_audio} onClick={() => void rerun()}>
              {rerunning ? "Starting…" : "Sync this recording"}
            </button>
          </div>
        )}

        {showResultBody && (
          <>
            <div className="inspector-top">
              <ProxyFrame
                src={rec.proxy_path ? api.proxyUrl(project.id, rec.id) : null}
                recT={frameRecT}
                durationS={rec.duration_s}
                caption={showCamT ? `camera ${formatOffset(camT)}` : `master ${formatOffset(masterT)}`}
                label={`${camera.label} frame`}
              />
              {hasResult && sync && (
                <div className="offset-readout">
                  <span className="field-label">Offset</span>
                  <span className="mono offset-value">{formatOffset(effective)}</span>
                  <span className="mono muted">{nudgeText(sync.nudge_s, fps)}</span>
                  <button type="button" className="btn ghost" disabled={!canNudge || !hasNudge} onClick={resetNudge}>
                    Reset nudge
                  </button>
                </div>
              )}
            </div>

            <div>
              <h3 className="sub-head">Check points (offset residual vs time)</h3>
              {windows.length && sync ? (
                <CheckPointStrip windows={windows} residuals={res} frameS={frame} durationS={rec.duration_s} selected={pointIdx} onSelect={selectPoint} />
              ) : (
                <TimeBar
                  value={Math.max(0, mappedRecT)}
                  durationS={rec.duration_s}
                  label="Point in the recording"
                  onPick={(t) => setMasterT(sync && stored !== "manual_required" ? toMaster(sync, t) : t)}
                />
              )}
            </div>

            <div>
              <p className="mono muted window-line">{`Window ${formatOffset(win.start)} – ${formatOffset(win.end)} (master)`}</p>
              {waveError ? (
                <div className="notice error">
                  <span className="grow">Couldn't load the waveform.</span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setWaveError(false);
                      setRetryToken((n) => n + 1);
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <Waveform
                  window={win}
                  master={masterAvailable ? masterPeaks : null}
                  camera={camSpan}
                  loading={loadingMaster || loadingCam}
                  label={`Master and ${camera.label} waveforms, 4 seconds around ${formatOffset(masterT)}`}
                  playhead={playhead}
                  onWidth={onWidth}
                />
              )}
              <div className="row legend">
                <span className="swatch master" aria-hidden="true" />
                <span className="muted">master (filled)</span>
                <span className="swatch cam" aria-hidden="true" />
                <span className="muted">{camera.label} (line)</span>
              </div>
            </div>

            <div className="row audition">
              <button type="button" className="btn" aria-label="Audition" aria-pressed={playing} disabled={!canAudition} onClick={toggleAudition}>
                {playing ? "❚❚ Stop" : "▶ Audition"}
              </button>
              <span>{`L master · R ${camera.label}`}</span>
              <button type="button" className="btn ghost" aria-pressed={loop} onClick={() => setLoop((l) => !l)}>
                <span aria-hidden="true">⟲</span> Loop
              </button>
              {auditionReason && <span className="muted">{auditionReason}</span>}
              {!auditionReason && !cameraUrl && <span className="muted">{needsOffset ? "No camera audio" : "No proxy yet: master only"}</span>}
            </div>
            {auditionError && (
              <p className="field-error" role="alert">
                {auditionError}
              </p>
            )}

            {hasResult && (
              <div className="row nudge">
                <span className="field-label">Nudge</span>
                {nudgeBtns.map(([d, text, words]) => (
                  <button key={text} type="button" className="btn mono" aria-label={`Nudge ${camera.label} ${words}`} disabled={!canNudge} onClick={() => nudge(d)}>
                    {text}
                  </button>
                ))}
              </div>
            )}
            {queue?.error && (
              <div className="notice error" role="alert">
                <span className="grow">{`Nudge didn't save. ${queue.error}`}</span>
                {queue.lost.length > 0 && (
                  <button type="button" className="btn" disabled={readOnly} onClick={props.onRetryNudge}>
                    Retry
                  </button>
                )}
                <button type="button" className="btn ghost" onClick={props.onDismissNudge}>
                  Dismiss
                </button>
              </div>
            )}

            <div className="row actions">
              {stored === "needs_review" && (
                <button type="button" className="btn" disabled={locked || accepting} onClick={() => void accept()}>
                  {accepting ? "Accepting…" : "Accept as synced"}
                </button>
              )}
              {!needsOffset && (
                <button type="button" className="btn ghost" disabled={locked || rerunning || !project.master_audio} onClick={askRerun}>
                  {rerunning ? "Starting…" : "Re-run this recording"}
                </button>
              )}
            </div>
            {actionError && (
              <p className="field-error" role="alert">
                {actionError}
              </p>
            )}

            <ManualOffset
              needsOffset={needsOffset}
              open={manualOpen}
              onToggle={() => (manualOpen ? setManualOpen(false) : openManual())}
              current={stored === "manual" && sync ? effective : null}
              frameS={frame}
              masterT={masterT}
              camT={camT}
              onMasterT={setMasterT}
              onCamT={setCamT}
              disabled={locked}
              onSave={saveManual}
              inputRef={manualInput}
            />
          </>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>

      {confirmRerun && (
        <ConfirmDialog
          title="Re-run sync for this recording?"
          confirmLabel="Re-run sync"
          busyLabel="Starting…"
          busy={rerunning}
          error={rerunError}
          onConfirm={() => void rerun()}
          onCancel={() => {
            setConfirmRerun(false);
            setRerunError(null);
          }}
        >
          {`Re-run sync for ${camera.label} ${file}? ${stored === "manual" ? "The offset set by hand" : `Its ${nudgeText(sync?.nudge_s ?? 0, fps)}`} will be replaced.`}
        </ConfirmDialog>
      )}
    </section>
  );
}
