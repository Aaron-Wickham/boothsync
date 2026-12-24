import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Icon } from "../ui/Icon";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { Camera, Health, Job } from "../api/types";
import CameraCard, { roleUnset } from "../components/CameraCard";
import MasterPanel from "../components/MasterPanel";
import { useSteadyStats } from "../components/useSteadyStats";
import SetFolderDrop from "../components/SetFolderDrop";
import TracklistPanel from "../components/TracklistPanel";
import { describeError, ENGINE_LOST_COPY } from "../lib/errors";
import { useHelpTour } from "../lib/help";
import { useJobStats } from "../lib/jobs";
import { baseName } from "../lib/mediaWarnings";
import { nextStep, readiness, type NextStep } from "../lib/readiness";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { Tour, useTour } from "../ui/Tour";
import { useProjectContext } from "../lib/useProject";
import { IMPORT_TOUR } from "./importTour";

/** Open the jobs popover through its app-bar button; leave it alone when it is already open (a click would close it). */
const openJobs = () => {
  const btn = document.querySelector<HTMLButtonElement>(".jobs-btn");
  if (btn && btn.getAttribute("aria-expanded") !== "true") btn.click();
};

/** A camera added with Add camera that nobody touched: still empty, still on the name and role it was made with. */
export function abandoned(projectId: string, c: Camera, madeLabel: string, jobs: Job[]): boolean {
  return c.recordings.length === 0 && c.label === madeLabel && roleUnset(projectId, c) && !jobs.some((j) => j.target === c.id);
}
const pendingKey = (projectId: string) => `boothsync:new-cameras:${projectId}`;
function readPending(projectId: string): Map<string, string> {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(pendingKey(projectId)) ?? "[]");
    return new Map(Array.isArray(v) ? (v as [string, string][]).filter((x) => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "string") : []);
  } catch {
    return new Map();
  }
}
function writePending(projectId: string, ids: Map<string, string>) {
  try {
    if (ids.size) window.localStorage.setItem(pendingKey(projectId), JSON.stringify([...ids]));
    else window.localStorage.removeItem(pendingKey(projectId));
  } catch {
    /* storage blocked: an untouched camera is still removed on leaving, just not after a closed window */
  }
}

/** A stage's dot: done (all of them), review (some need the DJ), else running. */
const stageTone = (done: number, total: number, review = 0) => (review > 0 ? "review" : total > 0 && done >= total ? "done" : total === 0 ? "idle" : "running");

export default function ImportScreen() {
  const { project, jobs, refetch, upsertJob, readOnly } = useProjectContext();
  const navigate = useNavigate();
  const stats = useSteadyStats(useJobStats(jobs, project));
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

  // cameras added here and never touched (no footage, name or role): removed again on leaving Import
  const untouched = useRef(new Map<string, string>());
  const latest = useRef({ project, jobs, refetch });
  latest.current = { project, jobs, refetch };
  useEffect(() => {
    const pid = project.id;
    const sweep = (ids: Map<string, string>) => {
      const { project: p, jobs: js, refetch: again } = latest.current;
      const gone = [...ids].filter(([id, label]) => {
        const c = p.cameras.find((x) => x.id === id);
        return !!c && abandoned(pid, c, label, js);
      });
      if (!gone.length) return;
      void Promise.allSettled(gone.map(async ([id]) => api.deleteCamera(pid, id))).then(() => again().catch(() => {}));
    };
    // one left by a window that closed on Import: cleared on the next visit
    sweep(readPending(pid));
    writePending(pid, new Map());
    const added = untouched.current; // the same Map for the screen's life: what was added by the time it leaves
    return () => {
      sweep(added);
      writePending(pid, new Map());
    };
  }, [project.id]);

  async function addCamera() {
    if (adding || readOnly) return;
    setAdding(true);
    setAddError(null);
    try {
      const cam = await api.addCamera(project.id);
      untouched.current.set(cam.id, cam.label);
      writePending(project.id, untouched.current);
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
      errors.add("Nothing to start: BoothSync has what it needs for these recordings.");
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
      } else if (e.shiftKey && e.code === "KeyA" && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        void live.current.addCamera();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const noCameras = project.cameras.length === 0;
  // the set folder's list is up: it is the one way forward, so the manual parts and the header's own button wait
  const [planShown, setPlanShown] = useState(false);
  // the folder's list stays up after a part of it failed (the project is no longer empty then), so Try again has it
  const [planOpen, setPlanOpen] = useState(false);
  // a new set: the folder drop is the way in (its button is the accent one)
  const fresh = noCameras && !project.master_audio;
  // the set folder picked in New project (router state): sorted straight away by SetFolderDrop
  const setFolder = (useLocation().state as { setFolder?: string } | null)?.setFolder ?? null;
  const addButton = (
    <button type="button" className="btn" disabled={adding || readOnly} onClick={() => void addCamera()}>
      {adding ? "Adding…" : <><Icon name="add" />Add camera</>}
    </button>
  );
  const goSync = () => navigate(`/p/${project.id}/sync`);

  function stripAction(s: NextStep) {
    switch (s.action) {
      case "master":
        return (
          <button type="button" className={`btn${fresh ? "" : " primary"}`} disabled={readOnly} onClick={() => master.current?.choose()}>
            Choose master audio…
          </button>
        );
      case "camera":
        return (
          <button type="button" className="btn primary" disabled={adding || readOnly} onClick={() => void addCamera()}>
            {adding ? "Adding…" : <><Icon name="add" />Add camera</>}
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
            {/* "Waiting on 2 proxies…" repeats the header's "Making proxies · ~14 min": heard, and on hover, not shown */}
            {!s.enabled && s.reason && (
              <span id={reasonId} className={/^Waiting on /.test(s.reason) ? "sr-only" : "next-step-reason muted"}>
                {s.reason}
              </span>
            )}
            <span title={!s.enabled && s.reason ? s.reason : undefined}>
              <button type="button" className="btn primary" disabled={!s.enabled} aria-describedby={!s.enabled && s.reason ? reasonId : undefined} onClick={goSync}>
                Continue to Sync
              </button>
            </span>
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
      <div className="import-top">
        <h1>Import</h1>
        <ol className="import-progress" aria-label="Progress">
          <li className={`stage ${stageTone(r.proxyDone, r.proxyTotal)}`}>
            <span className="dot" aria-hidden="true" />
            <span>{`Previews ${r.proxyDone} of ${r.proxyTotal}`}</span>
          </li>
          <li className={`stage ${stageTone(r.syncDone, r.syncTotal, r.needsReview + r.needsOffset)}`}>
            <span className="dot" aria-hidden="true" />
            <span>{`Synced ${r.syncDone} of ${r.syncTotal}`}</span>
          </li>
          {reviewLink && (
            <li className="stage review">
              <Link to={`/p/${project.id}/sync`} className="counts-link">
                {`${reviewLink} ›`}
              </Link>
            </li>
          )}
          {r.reason.note && <li className="stage note">{r.reason.note}</li>}
        </ol>
        <div className="next-step compact" role="region" aria-label="Next step">
          <div className="next-step-text grow">
            {/* "Ready: continue to Sync." says no more than its button: read out, not shown */}
            {planShown ? (
              <strong>Check the list, then Start import</strong>
            ) : (
              <>
                <strong className={step.action === "continue" && step.enabled ? "sr-only" : undefined}>{step.title}</strong>
                <span className="sr-only">{step.body}</span>
              </>
            )}
          </div>
          {!planShown && secondary}
          {!planShown && stripAction(step)}
        </div>
      </div>
      {startErrors.length > 0 && (
        <p className="field-error" role="alert">
          {startErrors.join(" ")}
        </p>
      )}

      {(fresh || planOpen) && <SetFolderDrop project={project} readOnly={readOnly} onChanged={refetch} initialFolder={setFolder} onPlanShown={setPlanShown} onOpen={setPlanOpen} />}
      {!(planShown && fresh) && (
      <div className={`import-layout${project.master_audio ? " with-side" : ""}`}>
        <div className="stack-lg import-main">
          <MasterPanel project={project} readOnly={readOnly} onChanged={refetch} handle={master} primary={false} />
          {noCameras ? (
            <div className="panel panel-body empty import-empty">
              <p>No cameras yet. Add one for each camera you filmed with.</p>
              {addButton}
            </div>
          ) : (
            <section className="stack" aria-label="Cameras">
              <div className="cam-grid">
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
                <div className="cam-add">
                  {addButton}
                  {project.cameras.length >= 5 && <span className="hint">Most sets use 2–5 cameras.</span>}
                </div>
              </div>
            </section>
          )}
          {addError && (
            <p className="field-error" role="alert">
              {addError}
            </p>
          )}
        </div>
        {project.master_audio && (
          <aside className="import-side">
            <TracklistPanel project={project} readOnly={readOnly} onChanged={refetch} jobs={jobs} />
          </aside>
        )}
      </div>
      )}
      <Tour id="import" steps={IMPORT_TOUR} open={tour.open} onClose={tour.close} focusOnOpen={tour.focusOnOpen} />
    </>
  );
}
