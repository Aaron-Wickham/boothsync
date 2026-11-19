import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { Health } from "../api/types";
import CameraCard from "../components/CameraCard";
import MasterPanel from "../components/MasterPanel";
import TracklistPanel from "../components/TracklistPanel";
import { describeError, ENGINE_LOST_COPY } from "../lib/errors";
import { useHelpTour } from "../lib/help";
import { useJobStats } from "../lib/jobs";
import { baseName } from "../lib/mediaWarnings";
import { nextStep, readiness, type NextStep } from "../lib/readiness";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { NextStepStrip } from "../ui/NextStepStrip";
import { Tour, useTour } from "../ui/Tour";
import { useProjectContext } from "../lib/useProject";
import { IMPORT_TOUR } from "./importTour";

/** Open the jobs popover through its app-bar button; leave it alone when it is already open (a click would close it). */
const openJobs = () => {
  const btn = document.querySelector<HTMLButtonElement>(".jobs-btn");
  if (btn && btn.getAttribute("aria-expanded") !== "true") btn.click();
};

export default function ImportScreen() {
  const { project, jobs, refetch, upsertJob, readOnly } = useProjectContext();
  const navigate = useNavigate();
  const stats = useJobStats(jobs, project);
  const r = readiness(project, jobs);
  const step = nextStep(project, jobs, stats.etaMin);
  const reasonId = useId();
  const master = useRef<{ choose(): void } | null>(null);
  const tour = useTour("import");
  useHelpTour("Show the Import tour", tour.start);

  const [health, setHealth] = useState<Health | null>(null);
  const [checking, setChecking] = useState(false);
  const checkLut = useCallback(async () => {
    setChecking(true);
    try {
      setHealth(await api.health());
    } catch {
      /* unknown stays unknown: no LUT warning is better than a wrong one */
    } finally {
      setChecking(false);
    }
  }, []);
  useEffect(() => {
    void checkLut();
  }, [checkLut]);
  const env = health ? { gplogLut: health.gplog_lut } : undefined;

  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [focusCam, setFocusCam] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusCam(null), []);

  async function addCamera() {
    if (adding || readOnly) return;
    setAdding(true);
    setAddError(null);
    try {
      const cam = await api.addCamera(project.id);
      await refetch();
      setFocusCam(cam.id);
    } catch (e) {
      setAddError(describeError(e, "Couldn't add a camera. Try again."));
    } finally {
      setAdding(false);
    }
  }

  const [starting, setStarting] = useState(false);
  const [startErrors, setStartErrors] = useState<string[]>([]);
  /** Queue whatever each stuck recording is missing; one failure doesn't stop the others. */
  async function startStuck() {
    if (starting || readOnly) return;
    setStarting(true);
    setStartErrors([]);
    const recs = project.cameras.flatMap((c) => c.recordings);
    const ids = r.stuckIds;
    const results = await Promise.allSettled(ids.map((id) => api.processRecording(project.id, id)));
    // per recording: its name, then the plain reason; a lost engine is said once, not per recording
    const errors = new Set<string>();
    results.forEach((res, i) => {
      if (res.status === "fulfilled") res.value.forEach(upsertJob);
      else if (res.reason instanceof ApiError && res.reason.status === 0) errors.add(ENGINE_LOST_COPY);
      else {
        const rec = recs.find((x) => x.id === ids[i]);
        const name = rec?.files[0] ? baseName(rec.files[0]) : "a recording";
        errors.add(`Couldn't start ${name}. ${describeError(res.reason, "Try again.", { plainOnly: true })}`);
      }
    });
    if (results.every((res) => res.status === "fulfilled" && res.value.length === 0)) {
      errors.add("Nothing to start: MultiCut has what it needs for these recordings.");
    }
    setStartErrors([...errors]);
    try {
      await refetch();
    } catch {
      /* the jobs stream and the next refetch catch up; the start results are already shown */
    } finally {
      setStarting(false);
    }
  }
  // the errors belong to the stuck step: once it is gone, so are they
  useEffect(() => {
    if (step.action !== "restart") setStartErrors([]);
  }, [step.action]);

  const live = useRef({ addCamera, ready: r.ready, go: () => navigate(`/p/${project.id}/sync`) });
  live.current = { addCamera, ready: r.ready, go: () => navigate(`/p/${project.id}/sync`) };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // nothing acts behind an open menu, popover, dialog or tour (Esc is the layer stack's)
      if (topLayerOpen()) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (live.current.ready) {
          e.preventDefault();
          live.current.go();
        }
      } else if (e.key === "A" && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        void live.current.addCamera();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const noCameras = project.cameras.length === 0;
  const addButton = (
    <button type="button" className="btn" disabled={adding || readOnly} onClick={() => void addCamera()}>
      {adding ? "Adding…" : "+ Add camera"}
    </button>
  );
  const goSync = () => navigate(`/p/${project.id}/sync`);

  function stripAction(s: NextStep) {
    switch (s.action) {
      case "master":
        return (
          <button type="button" className="btn primary" disabled={readOnly} onClick={() => master.current?.choose()}>
            Choose master audio…
          </button>
        );
      case "camera":
        return (
          <button type="button" className="btn primary" disabled={adding || readOnly} onClick={() => void addCamera()}>
            {adding ? "Adding…" : "+ Add camera"}
          </button>
        );
      case "restart":
        return (
          <button type="button" className="btn primary" disabled={starting || readOnly} onClick={() => void startStuck()}>
            {starting ? "Starting…" : "Start them"}
          </button>
        );
      case "continue":
        return (
          <>
            {!s.enabled && s.reason && (
              <span id={reasonId} className="next-step-reason muted">
                {s.reason}
              </span>
            )}
            <button type="button" className="btn primary" disabled={!s.enabled} aria-describedby={!s.enabled && s.reason ? reasonId : undefined} onClick={goSync}>
              Continue to Sync
            </button>
          </>
        );
    }
  }

  const secondary =
    step.secondary?.kind === "review" ? (
      <Link to={`/p/${project.id}/sync`} className="next-step-link">
        {`Check the ${step.secondary.count} that are done ›`}
      </Link>
    ) : step.secondary?.kind === "jobs" ? (
      <button type="button" className="btn ghost" onClick={openJobs}>
        See the jobs list
      </button>
    ) : null;

  const needs = (k: number) => (k === 1 ? "needs" : "need");
  const reviewLink = [
    r.needsReview > 0 && `${r.needsReview} ${needs(r.needsReview)} a listen`,
    r.needsOffset > 0 && `${r.needsOffset} ${needs(r.needsOffset)} ${r.needsOffset === 1 ? "an offset" : "offsets"}`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <h1>Import</h1>
      <div className="import-strip">
        <NextStepStrip title={step.title} action={stripAction(step)} secondary={secondary}>
          {step.body}
        </NextStepStrip>
      </div>
      <div className="import-counts">
        <span>{`Proxies ${r.proxyDone} of ${r.proxyTotal}`}</span>
        <span>{`Synced ${r.syncDone} of ${r.syncTotal}`}</span>
        {reviewLink && (
          <Link to={`/p/${project.id}/sync`} className="counts-link">
            {`${reviewLink} ›`}
          </Link>
        )}
        {r.reason.note && <span>{r.reason.note}</span>}
      </div>
      {startErrors.length > 0 && (
        <p className="field-error" role="alert">
          {startErrors.join(" ")}
        </p>
      )}

      <div className="stack-lg">
        <MasterPanel project={project} readOnly={readOnly} onChanged={refetch} handle={master} primary={false} />
        {project.master_audio && <TracklistPanel project={project} readOnly={readOnly} onChanged={refetch} jobs={jobs} />}
        {noCameras ? (
          <div className="panel panel-body empty import-empty">
            <p>No cameras yet. Add one for each GoPro you filmed with.</p>
            {addButton}
          </div>
        ) : (
          <>
            {project.cameras.map((c) => (
              <CameraCard
                key={c.id}
                project={project}
                camera={c}
                jobs={jobs}
                jobEta={stats.jobEta}
                env={env}
                readOnly={readOnly}
                autoEdit={focusCam === c.id}
                onEditStarted={clearFocus}
                checkingLut={checking}
                onCheckLut={() => void checkLut()}
                onChanged={refetch}
                upsertJob={upsertJob}
              />
            ))}
            <div className="row">
              {addButton}
              {project.cameras.length >= 5 && <span className="hint">Most sets use 2–5 cameras.</span>}
            </div>
          </>
        )}
        {addError && (
          <p className="field-error" role="alert">
            {addError}
          </p>
        )}
      </div>
      <Tour id="import" steps={IMPORT_TOUR} open={tour.open} onClose={tour.close} focusOnOpen={tour.focusOnOpen} />
    </>
  );
}
