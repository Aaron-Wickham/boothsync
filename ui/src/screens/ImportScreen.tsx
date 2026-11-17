import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Health } from "../api/types";
import CameraCard from "../components/CameraCard";
import MasterPanel from "../components/MasterPanel";
import { describeError } from "../lib/errors";
import { useJobStats } from "../lib/jobs";
import { readiness } from "../lib/readiness";
import { isTyping, modalOpen } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { useProjectContext } from "../lib/useProject";

/** Open the jobs popover through its app-bar button; leave it alone when it is already open (a click would close it). */
const openJobs = () => {
  const btn = document.querySelector<HTMLButtonElement>(".jobs-btn");
  if (btn && btn.getAttribute("aria-expanded") !== "true") btn.click();
};

export default function ImportScreen() {
  const { project, jobs, refetch, upsertJob, readOnly } = useProjectContext();
  const navigate = useNavigate();
  const stats = useJobStats(jobs);
  const r = readiness(project, jobs);
  const reasonId = useId();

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

  const live = useRef({ addCamera, ready: r.ready, go: () => navigate(`/p/${project.id}/sync`) });
  live.current = { addCamera, ready: r.ready, go: () => navigate(`/p/${project.id}/sync`) };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // nothing acts behind an open menu, popover, dialog or tour (Esc is the layer stack's)
      if (modalOpen() || topLayerOpen()) return;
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
    <button type="button" className={`btn${noCameras && project.master_audio ? " primary" : ""}`} disabled={adding || readOnly} onClick={() => void addCamera()}>
      {adding ? "Adding…" : "+ Add camera"}
    </button>
  );
  const reasonLine = [r.reason.text, r.reason.note].filter(Boolean).join(" · ");

  return (
    <>
      <div className="readiness">
        <h1>Import</h1>
        <div className="counts">
          <span>{`Proxies ${r.proxyDone}/${r.proxyTotal}`}</span>
          <span>{`Synced ${r.syncDone}/${r.syncTotal}`}</span>
          {stats.etaMin != null && <span>{`~${stats.etaMin} min left`}</span>}
          {(r.needsReview > 0 || r.needsOffset > 0) && (
            <Link to={`/p/${project.id}/sync`} className="badge review">
              {[r.needsReview > 0 && `${r.needsReview} needs review`, r.needsOffset > 0 && `${r.needsOffset} needs offset`].filter(Boolean).join(" · ")}
            </Link>
          )}
          {r.failed > 0 && <span className="badge failed">{`${r.failed} failed`}</span>}
        </div>
        <div className="right">
          <span id={reasonId} className="reason">
            {reasonLine}
          </span>
          {r.reason.action === "jobs" && (
            <button type="button" className="btn ghost" onClick={openJobs}>
              See the jobs list
            </button>
          )}
          <button
            type="button"
            className={`btn${r.ready ? " primary" : ""}`}
            disabled={!r.ready}
            aria-describedby={reasonId}
            onClick={() => navigate(`/p/${project.id}/sync`)}
          >
            Continue to sync review
          </button>
        </div>
      </div>

      <div className="stack-lg">
        <MasterPanel project={project} readOnly={readOnly} onChanged={refetch} />
        {noCameras ? (
          <div className="panel panel-body empty">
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
    </>
  );
}
