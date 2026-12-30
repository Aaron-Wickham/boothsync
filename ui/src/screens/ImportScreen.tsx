import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { Camera, Job } from "../api/types";
import { useColour } from "../lib/colour";
import CameraCard, { roleUnset } from "../components/CameraCard";
import MasterPanel from "../components/MasterPanel";
import RoomCard from "../components/RoomCard";
import { LiveJobs, LiveText, RowJobs, SetJobs } from "../components/LiveJobs";
import SetFolderDrop from "../components/SetFolderDrop";
import TracklistPanel from "../components/TracklistPanel";
import { describeError, ENGINE_LOST_COPY } from "../lib/errors";
import { desktop } from "../lib/desktop";
import { useHelpTour } from "../lib/help";
import { baseName } from "../lib/mediaWarnings";
import { nextStep, readiness, type NextStep } from "../lib/readiness";
import { isAudioPath, soundRows } from "../lib/roomSound";
import { failedSyncTargets } from "../lib/attention";
import { placedByClock } from "../lib/reasons";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { Notice } from "../ui/Notice";
import { NextStepButton } from "../shell/NextStep";
import { PageHeader } from "../ui/PageHeader";
import { StatusDot } from "../ui/StatusDot";
import { Tour, useTour } from "../ui/Tour";
import { SettingStepsContext } from "../lib/settingSteps";
import { outAndBack, takeRecordings } from "../lib/takeOut";
import { useImportHistory } from "../lib/useImportHistory";
import { useProjectCore } from "../lib/useProject";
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

export default function ImportScreen() {
  const { project, jobs, refetch, upsertJob, readOnly } = useProjectCore();
  const navigate = useNavigate();
  const r = readiness(project, jobs);
  const step = nextStep(project, jobs, null);
  const master = useRef<{ choose(): void } | null>(null);
  const tour = useTour("import");
  useHelpTour("Show the Import tour", tour.start);

  const colour = useColour(project.id);
  const { steps, said } = useImportHistory(readOnly);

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
      await steps.change("Add camera", async () => {
        const at = latest.current.project.cameras.length;
        const cam = await api.addCamera(project.id);
        untouched.current.set(cam.id, cam.label);
        writePending(project.id, untouched.current);
        await refetch();
        setFocusCam(cam.id);
        // one nobody touched is taken away on leaving Import: undoing it then is no error
        const { out, back } = outAndBack(project.id, async () => [(await api.deleteCamera(project.id, cam.id)).removed], refetch, { gone: { camera: cam, at, recs: [], row_too: true } });
        return { undo: out, redo: back };
      });
    } catch (e) {
      setAddError(describeError(e, "Couldn't add a camera. Try again."));
    } finally {
      setAdding(false);
    }
  }

  // sound files: the music when there is none yet, else room sounds (the engine's rule)
  const [soundBusy, setSoundBusy] = useState(false);
  const [soundError, setSoundError] = useState<string | null>(null);
  async function addSounds(paths: string[]) {
    setSoundBusy(true);
    setSoundError(null);
    try {
      await steps.change("Add room sound", async () => {
        const got = await api.addSounds(project.id, paths);
        if (got.unreadable.length) setSoundError(`Couldn't read ${got.unreadable.join(", ")}.`);
        await refetch();
        if (!got.added.length) return null; // the music, or tracks of a take that was here: not a step
        const { out, back } = outAndBack(project.id, takeRecordings(project.id, got.added), refetch);
        return { undo: out, redo: back };
      });
    } catch (e) {
      setSoundError(describeError(e, "Couldn't add the sound. Try again."));
    } finally {
      setSoundBusy(false);
    }
  }
  async function chooseSounds() {
    setSoundError(null);
    try {
      const { paths } = await api.pick("sounds");
      if (paths.length) await addSounds(paths);
    } catch (e) {
      setSoundError(describeError(e, "Couldn't open the picker. Try again."));
    }
  }
  const [over, setOver] = useState(false);
  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const app = desktop();
    const files = [...e.dataTransfer.files];
    if (!files.length || readOnly || soundBusy) return;
    if (!app) return setSoundError("A browser can't tell where a dropped file is. Press Add room sound instead.");
    const paths = files.map((f) => app.pathForFile(f));
    const sounds = paths.filter(isAudioPath);
    if (sounds.length) void addSounds(sounds);
    else setSoundError("Drop sound files here. Video goes in with a camera's Add files.");
  }

  const [starting, setStarting] = useState(false);
  const [startErrors, setStartErrors] = useState<string[]>([]);
  /** Queue whatever each stuck recording is missing; one failure doesn't stop the others. */
  async function startStuck() {
    if (starting || readOnly) return;
    setStarting(true);
    setStartErrors([]);
    const recs = soundRows(project).flatMap((c) => c.recordings);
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
  const fresh = noCameras && !project.master_audio && !project.room_sounds?.length;
  // the set folder picked in New project (router state): sorted straight away by SetFolderDrop
  const setFolder = (useLocation().state as { setFolder?: string } | null)?.setFolder ?? null;
  const addButton = (
    <Button disabled={adding || readOnly} onClick={() => void addCamera()}>
      {adding ? "Adding…" : <><Icon name="add" />Add camera</>}
    </Button>
  );
  const rooms = project.room_sounds ?? [];
  // before there is music the first sound file is the music, so its own button comes first
  const soundButton = (project.master_audio || rooms.length > 0) && (
    <button type="button" className="btn" title="A recorder in the room: WAV, MP3, M4A, AIFF or FLAC" disabled={soundBusy || readOnly} onClick={() => void chooseSounds()}>
      {soundBusy ? "Adding…" : <><Icon name="add" />Add room sound</>}
    </button>
  );
  // Sync is a check: with every recording matched by sound and nothing to look at, the way on is Drops (Sync stays in the steps)
  const syncFailed = failedSyncTargets(jobs);
  const syncSettled = soundRows(project).flatMap((c) => c.recordings).every((x) => {
    const s = project.sync[x.id];
    return !x.offline && !syncFailed.has(x.id) && (s?.status === "ok" || s?.status === "manual") && !(placedByClock(s) && (s.decision_rev ?? 0) === 0);
  });
  const goSync = () => navigate(`/p/${project.id}/${syncSettled ? "drops" : "sync"}`);

  function stripAction(s: NextStep) {
    switch (s.action) {
      case "master":
        return (
          <button type="button" className={`btn${fresh ? "" : " primary"}`} disabled={readOnly} onClick={() => master.current?.choose()}>
            Choose music…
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
        return null; // the app bar's Next: Sync
    }
  }

  const secondary =
    step.secondary?.kind === "review" ? (
      <Link to={`/p/${project.id}/sync`} className="next-step-link">
        {`Check the ${step.secondary.count} that ${step.secondary.count === 1 ? "is" : "are"} done`}
        <Icon name="chevronRight" />
      </Link>
    ) : step.secondary?.kind === "jobs" ? (
      <button type="button" className="btn ghost" onClick={openJobs}>
        See the jobs list
      </button>
    ) : null;

  const withFootage = project.cameras.filter((c) => c.recordings.length > 0);
  // a camera whose drive is away isn't ready: its row says File missing
  const readyCams = withFootage.filter((c) => !c.recordings.some((x) => x.offline)).length;
  const readyText = `${readyCams === withFootage.length ? "" : `${readyCams} of `}${withFootage.length} ${withFootage.length === 1 ? "camera" : "cameras"} ready`;
  const allIn = step.action === "continue" && step.enabled;
  const needs = (k: number) => (k === 1 ? "needs" : "need");
  const reviewLink = [
    r.needsReview > 0 && `${r.needsReview} ${needs(r.needsReview)} a look`,
    r.needsOffset > 0 && `${r.needsOffset} ${needs(r.needsOffset)} lining up`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <SettingStepsContext.Provider value={steps}>
      <LiveJobs project={project}>
      <h1 className="sr-only">Import</h1>
      <p className="sr-only" role="status">
        {said}
      </p>
      {/* white once it can be pressed; while the set-folder list is open its Start import is */}
      <NextStepButton name={allIn && syncSettled ? "Drops" : "Sync"} primary={!planShown} disabled={!allIn} reason={step.action === "continue" ? step.reason : step.title} onClick={goSync} />
      <PageHeader
        className="import-header"
        status={planShown ? "Check the list, then Start import" : allIn ? readyText : <LiveText of={(s) => nextStep(project, jobs, s.importMin).title} />}
        detail={
          <>
            {!planShown && <span>{step.body}</span>} <span>{`Previews ${r.proxyDone} of ${r.proxyTotal}`}</span> <span>{`In time ${r.syncDone} of ${r.syncTotal}`}</span>
          </>
        }
        links={
          !planShown && (reviewLink || r.reason.note) ? (
            <>
              {reviewLink && (
                <Link to={`/p/${project.id}/sync`} className="counts-link">
                  <StatusDot kind="review" />
                  {reviewLink}
                </Link>
              )}
              {r.reason.note && <span className="muted">{r.reason.note}</span>}
            </>
          ) : undefined
        }
        secondary={!planShown && secondary}
        action={!planShown && stripAction(step)}
      />
      {startErrors.length > 0 && (
        <Notice tone="error" role="alert">
          {startErrors.join(" ")}
        </Notice>
      )}

      {(fresh || planOpen) && <SetFolderDrop project={project} readOnly={readOnly} onChanged={refetch} initialFolder={setFolder} onPlanShown={setPlanShown} onOpen={setPlanOpen} onSounds={(paths) => void addSounds(paths)} />}
      {!(planShown && fresh) && (
      <div className={`import-layout${project.master_audio ? " with-side" : ""}`}>
        <div
          className={`stack-lg import-main${over ? " over" : ""}`}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
          onDrop={onDrop}
        >
          <MasterPanel project={project} readOnly={readOnly} onChanged={refetch} handle={master} primary={false} />
          {noCameras && rooms.length === 0 ? (
            <div className="panel panel-body empty import-empty">
              <p>No cameras yet</p>
              <div className="row wrap">
                {step.action !== "camera" && addButton}
                {soundButton}
              </div>
            </div>
          ) : (
            <section className="stack" aria-label={rooms.length ? "Cameras and room sound" : "Cameras"}>
              {colour.failed && (
                <Notice tone="error" role="alert" action={{ label: "Try again", onClick: colour.refetch }}>
                  Couldn't load how the cameras were filmed.
                </Notice>
              )}
              <div className="cam-grid">
                {project.cameras.map((c) => (
                  <RowJobs key={c.id} ids={[c.id, ...c.recordings.map((x) => x.id)]}>
                    {(own, jobEta) => (
                      <CameraCard
                        project={project}
                        camera={c}
                        jobs={own}
                        jobEta={jobEta}
                        colour={colour}
                        readOnly={readOnly}
                        autoEdit={focusCam === c.id}
                        onEditStarted={clearFocus}
                        onChanged={refetch}
                        upsertJob={upsertJob}
                      />
                    )}
                  </RowJobs>
                ))}
                {rooms.map((room) => (
                  <RowJobs key={room.id} ids={[room.id, ...room.recordings.map((x) => x.id)]}>
                    {(own, jobEta) => <RoomCard project={project} room={room} jobs={own} jobEta={jobEta} readOnly={readOnly} onChanged={refetch} upsertJob={upsertJob} />}
                  </RowJobs>
                ))}
                <div className="cam-add">
                  {addButton}
                  {soundButton}
                  {project.cameras.length >= 5 && <span className="hint">Most sets use 2–5 cameras.</span>}
                </div>
              </div>
            </section>
          )}
          {soundError && (
            <p className="field-error" role="alert">
              {soundError}
            </p>
          )}
          {addError && (
            <p className="field-error" role="alert">
              {addError}
            </p>
          )}
        </div>
        {project.master_audio && (
          <aside className="import-side">
            <SetJobs>{(own) => <TracklistPanel project={project} readOnly={readOnly} onChanged={refetch} jobs={own} />}</SetJobs>
          </aside>
        )}
      </div>
      )}
      {/* it points at the rows, which the set folder's list replaces: it waits for them */}
      <Tour id="import" steps={IMPORT_TOUR} open={tour.open && !planShown} onClose={tour.close} focusOnOpen={tour.focusOnOpen} />
      </LiveJobs>
    </SettingStepsContext.Provider>
  );
}
