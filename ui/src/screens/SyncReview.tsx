import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import ConfirmDialog from "../components/ConfirmDialog";
import { listOrder } from "../components/syncOrder";
import { LiveJobs, LiveText } from "../components/LiveJobs";
import SyncAll from "../components/SyncAll";
import SyncInspector from "../components/SyncInspector";
import SyncTable, { byCamera, type SyncRow } from "../components/SyncTable";
import { failedSyncTargets } from "../lib/attention";
import { useColour } from "../lib/colour";
import { LiveColourContext, liveColours } from "../lib/liveColour";
import { describeError } from "../lib/errors";
import { useHelpTour } from "../lib/help";
import { latestJob } from "../lib/jobs";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { needsAttention } from "../lib/status";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { continueGateLines, continueGateTitle, type GateNeed, type StripInput, nextToReview, rerunConfirmLines, rerunPlan, reviewOrder, rowStatus, syncStrip } from "../lib/syncReview";
import { useNudgeHistory } from "../lib/useNudgeHistory";
import { useNudgeQueues } from "../lib/useNudgeQueue";
import { useProjectCore } from "../lib/useProject";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { NextStepButton } from "../shell/NextStep";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { Tour, useTour } from "../ui/Tour";
import { SYNC_TOUR } from "./syncTour";
import { musicOfflineText } from "../lib/missing";
import { soundRows } from "../lib/roomSound";
import { STEP_LABEL } from "../lib/steps";
import { ALL } from "../lib/syncAll";

export default function SyncReview() {
  const { project, jobs, refetch, upsertJob, readOnly, offline } = useProjectCore();
  const navigate = useNavigate();
  const { view: colourView } = useColour(project.id);
  const liveColour = useMemo(() => liveColours(project.id, colourView), [project.id, colourView]);
  const [params, setParams] = useSearchParams();
  const queues = useNudgeQueues(project, refetch);
  const failed = useMemo(() => failedSyncTargets(jobs), [jobs]);
  const syncActive = jobs.some((j) => j.kind === "sync" && (j.status === "queued" || j.status === "running"));

  // ---- frozen order: set on load and when a re-run finishes, never while he works ----
  const [order, setOrder] = useState<string[]>(() => listOrder(project));
  const [resortPending, setResortPending] = useState(false);
  useEffect(() => {
    // Camera order, then time. While you work nothing already listed moves: new recordings slot in when the set of
    // recordings changes, and a sync that re-places them re-sorts once it has finished (below).
    const ids = new Set(soundRows(project).flatMap((c) => c.recordings.map((r) => r.id)));
    setOrder((cur) => (cur.length === ids.size && cur.every((id) => ids.has(id)) ? cur : listOrder(project)));
  }, [project]);
  useEffect(() => {
    if (!resortPending || syncActive) return;
    setResortPending(false);
    void refetch().then((p) => p && setOrder(listOrder(p)));
  }, [resortPending, syncActive, refetch]);

  const rows: SyncRow[] = useMemo(() => {
    const byId = new Map(soundRows(project).flatMap((c) => c.recordings.map((r) => [r.id, { camera: c, recording: r }] as const)));
    return order.flatMap((id) => {
      const hit = byId.get(id);
      return hit ? [{ ...hit, sync: queues.display(id), syncJob: latestJob(jobs, "sync", id) }] : [];
    });
  }, [order, project, jobs, queues]);

  // ---- selection (?rec= preselects; the first, most urgent row otherwise) ----
  const requested = params.get("rec");
  // "All cameras": offered once two or more have a place against the music, so there is something to play together
  const placedCams = byCamera(rows).filter((rs) => rs.some((r) => ["ok", "manual", "needs_review"].includes(project.sync[r.recording.id]?.status ?? ""))).length;
  const allOffered = !!project.master_audio && placedCams >= 2;
  // the row opened first is the one that needs you most; with nothing to settle, all of them together
  const firstToOpen = () => {
    const urgent = reviewOrder(project, failed)[0];
    if (urgent && order.includes(urgent) && needsAttention(project.sync[urgent], failed.has(urgent))) return urgent;
    return allOffered ? ALL : (order[0] ?? null);
  };
  const [selected, setSelected] = useState<string | null>(() => (requested && order.includes(requested) ? requested : firstToOpen()));
  const selectedStatus = selected && selected !== ALL ? rowStatus(project.sync[selected], latestJob(jobs, "sync", selected)) : null;
  const selectedPlayable = selected === ALL || selectedStatus === "ok" || selectedStatus === "manual" || selectedStatus === "needs_review";
  // the first-run tour points at Play: open it on its own once the camera shown has a result to play
  const tour = useTour("sync", selectedPlayable);
  useHelpTour("Show the Sync tour", tour.start);
  useEffect(() => {
    if (requested && requested !== selected && order.includes(requested)) setSelected(requested);
    // follow the URL only when it changes (a Timeline link), not on every selection
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested]);
  useEffect(() => {
    if (selected === ALL ? !allOffered : selected && !order.includes(selected)) setSelected(firstToOpen());
    else if (!selected && order.length) setSelected(firstToOpen());
    // firstToOpen reads the project as it is when the list or the selection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, selected, allOffered]);
  /** "Looks off?": the recording whose guided fix is open; another camera closes it. */
  const [fixing, setFixing] = useState<string | null>(null);
  const select = useCallback(
    (id: string) => {
      setSelected(id);
      setFixing((cur) => (cur === id ? cur : null));
      setParams((p) => {
        const next = new URLSearchParams(p);
        if (id === ALL) next.delete("rec");
        else next.set("rec", id);
        return next;
      }, { replace: true });
    },
    [setParams],
  );
  const history = useNudgeHistory(
    project,
    queues,
    (id) => !readOnly && latestJob(jobs, "sync", id)?.status !== "running",
    (id) => id !== selected && select(id),
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const open = useCallback(
    (id: string) => {
      select(id);
      requestAnimationFrame(() => headingRef.current?.focus());
    },
    [select],
  );
  const looksOff = useCallback(
    (id: string) => {
      open(id);
      setFixing(id);
    },
    [open],
  );
  /** The panel is a new one for each recording: focus goes back to the part just picked. */
  const openPart = useCallback(
    (id: string) => {
      select(id);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.sync-parts [aria-checked="true"]')?.focus());
    },
    [select],
  );
  // Keep keyboard focus on the selected row when it moves by keys.
  const focusRowNext = useRef(false);
  useEffect(() => {
    const active = document.activeElement;
    const onRow = active instanceof HTMLTableRowElement && active.closest(".sync-table");
    if ((onRow || focusRowNext.current) && selected)
      document.querySelector<HTMLElement>(`.sync-table tr[data-rec="${CSS.escape(selected)}"]`)?.focus();
    focusRowNext.current = false;
  }, [selected]);

  const attentionRows = rows.filter((r) => needsAttention(project.sync[r.recording.id], failed.has(r.recording.id)));
  const statusOf = (r: SyncRow) => rowStatus(project.sync[r.recording.id], r.syncJob);
  // never synced: reachable ones (what Sync all would sync, as rerunPlan) block Continue; the rest go through the soft gate
  const reachable = (r: SyncRow) => !!project.master_audio && r.recording.media.length > 0 && !r.recording.offline;
  const unsynced = rows.filter((r) => statusOf(r) === "pending");
  const notSynced = unsynced.filter(reachable).length;
  // the verdict counts cameras, each by what it needs most
  const cams = byCamera(rows);
  const camsWith = (test: (r: SyncRow) => boolean) => cams.filter((rs) => rs.some(test)).length;
  const needsLineUp = (r: SyncRow) => statusOf(r) === "manual_required";
  const hasRooms = !!project.room_sounds?.length;
  const strip: StripInput = {
    cameras: cams.length,
    rooms: hasRooms,
    attention: camsWith((r) => attentionRows.includes(r)),
    needsOffset: camsWith(needsLineUp),
    failed: cams.filter((rs) => rs.some((r) => statusOf(r) === "failed") && !rs.some((r) => needsLineUp(r) || statusOf(r) === "needs_review")).length,
    running: camsWith((r) => statusOf(r) === "running"),
    notSynced: camsWith((r) => statusOf(r) === "pending" && reachable(r)),
    unreachable: camsWith((r) => statusOf(r) === "pending" && !reachable(r)),
    offline: camsWith((r) => r.recording.offline),
    noMaster: !project.master_audio,
    etaMin: null,
  };
  const step = syncStrip(strip);
  // what the soft gate lists: everything that needs you, plus never-synced recordings Sync all can't reach
  const gateRows = [...attentionRows, ...unsynced.filter((r) => !reachable(r))];
  const gateNeed = (r: SyncRow): GateNeed => {
    if (!attentionRows.includes(r)) return "unreachable";
    const st = statusOf(r);
    return st === "manual_required" ? "offset" : st === "failed" ? "failed" : "listen";
  };
  // blocked (running or reachable never-synced) > soft gate > go. While attention > 0 the strip has no primary:
  // the panel's Looks right (or, after it, "Next: check …") is the accent one.
  const continueMode: "gate" | "blocked" | "go" = !step.enabled ? "blocked" : gateRows.length > 0 ? "gate" : "go";
  const anyResult = rows.some((r) => project.sync[r.recording.id]);

  // ---- re-run all ----
  const plan = rerunPlan(project);
  const [confirmRerun, setConfirmRerun] = useState(false);
  const [rerunBusy, setRerunBusy] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const runAll = async () => {
    setRerunBusy(true);
    setRerunError(null);
    try {
      const started = await api.resync(project.id);
      started.forEach(upsertJob);
      setResortPending(true);
      setConfirmRerun(false);
    } catch (e) {
      setRerunError(describeError(e, "Couldn't start syncing."));
    } finally {
      setRerunBusy(false);
    }
  };
  const rerunReason = readOnly
    ? "Changes are off until BoothSync is back."
    : !project.master_audio
      ? null // the notice below says what to do
      : project.master_offline
        ? musicOfflineText(project)
      : syncActive
        ? null // the button says "Sync running…"
        : plan.count === 0
          ? plan.manualKept > 0
            ? "Nothing to sync: every recording is set by hand."
            : "Nothing to sync: no recording is online with media."
          : null;
  const rerunWhy = rerunReason ?? (anyResult && syncActive && !rerunBusy ? "A sync is running." : null);
  const askRerun = () => {
    setRerunError(null);
    if (plan.needsConfirm) setConfirmRerun(true);
    else void runAll();
  };

  // ---- continue (soft gate while anything needs you; blocked while syncing or never synced) ----
  const [gateOpen, setGateOpen] = useState(false);
  const after = project.event ? "sets" : "drops";
  const toNext = useCallback(() => navigate(`/p/${project.id}/${after}`), [navigate, project.id, after]);
  const noRecordings = rows.length === 0;
  const tryContinue = useCallback(() => {
    if (noRecordings || continueMode === "blocked") return;
    if (continueMode === "gate") setGateOpen(true);
    else toNext();
  }, [noRecordings, continueMode, toNext]);

  const rerunWhyId = useId();

  // ---- screen keys: ↑ ↓ ⇧N ⌘↵ (inspector keys live in the inspector) ----
  const live = useRef({ rows, selected, select, tryContinue, attentionRows, allOffered });
  live.current = { rows, selected, select, tryContinue, attentionRows, allOffered };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // nothing acts behind an open menu, popover, dialog or tour (Esc is the layer stack's)
      if (topLayerOpen()) return;
      const k = live.current;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        k.tryContinue();
        return;
      }
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const idx = k.rows.findIndex((r) => r.recording.id === k.selected);
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey) {
        if (e.target instanceof HTMLElement && e.target.closest('[role="listbox"], [role="slider"], [role="separator"], [role="radiogroup"]')) return;
        e.preventDefault();
        // "All cameras" is the row above the first
        const ids = [...(k.allOffered ? [ALL] : []), ...k.rows.map((r) => r.recording.id)];
        const at = ids.indexOf(k.selected ?? "");
        const next = ids[Math.max(0, Math.min(ids.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))];
        if (next) {
          // the inspector remounts for the new row: keep focus on the list instead of dropping it to <body>
          if (e.target instanceof Element && e.target.closest(".inspector")) focusRowNext.current = true;
          k.select(next);
        }
      } else if (e.shiftKey && e.code === "KeyN") {
        const att = k.attentionRows;
        if (!att.length) return;
        e.preventDefault();
        const after = att.find((r) => k.rows.indexOf(r) > idx) ?? att[0];
        k.select(after.recording.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // the file only when its camera has more than one recording (which one?)
  const gateItems = gateRows.map((r) => ({ camera: r.camera.label, file: r.camera.recordings.length > 1 ? stemText(recordingLabel(r.recording, r.camera, project)) : null, need: gateNeed(r) }));
  const sel = rows.find((r) => r.recording.id === selected);
  const nextId = selected ? nextToReview(rows.map((r) => r.recording.id), selected, new Set(attentionRows.map((r) => r.recording.id))) : null;
  const nextRow = nextId ? rows.find((r) => r.recording.id === nextId) : undefined;
  const next = nextRow ? { id: nextRow.recording.id, label: nextRow.camera.label } : null;
  const parts = sel ? rows.filter((r) => r.camera.id === sel.camera.id).map((r) => ({ id: r.recording.id, name: stemText(recordingLabel(r.recording, r.camera, project)), needsLook: attentionRows.includes(r) })) : [];
  const blockedReason = continueMode === "blocked" && step.reason ? step.reason : null;
  const syncAllDisabled = readOnly || rerunBusy || syncActive || !project.master_audio || project.master_offline || plan.count === 0;
  // the header's own Sync all: once anything has a result, or while never-synced recordings wait and the strip
  // doesn't already offer Sync all (e.g. a failed one holds the strip); never two Sync all buttons at once
  const headerSync = anyResult || (notSynced > 0 && step.action !== "sync");
  const syncAllButton = (
    <button type="button" className="btn primary" disabled={syncAllDisabled} onClick={askRerun}>
      {rerunBusy ? "Starting…" : "Sync all"}
    </button>
  );
  const stripAction =
    step.action === "sync" ? (
      syncAllButton
    ) : step.action === "master" ? (
      <Link to={`/p/${project.id}/import`} className="next-step-link">
        Go to Import
      </Link>
    ) : null;
  return (
    <LiveJobs project={project}>
      <h1 className="sr-only">Sync</h1>
      <p className="sr-only" role="status">
        {history.said}
      </p>
      <NextStepButton
        name={STEP_LABEL[after]}
        primary={step.action === "continue"}
        disabled={noRecordings || continueMode === "blocked"}
        reason={noRecordings ? "Add a camera first" : blockedReason}
        onClick={tryContinue}
      />
      {!noRecordings && (
        <div className="sync-strip">
          <PageHeader
            status={step.title}
            detail={<LiveText of={(s) => syncStrip({ ...strip, etaMin: s.syncMin }).body} />}
            links={
              headerSync && rerunWhy ? (
                <span id={rerunWhyId} className="muted">
                  {rerunWhy}
                </span>
              ) : undefined
            }
            secondary={
              // before any result Sync all is the way forward; once there are results it is a rare re-run, a quiet button
              headerSync && (
                <Button variant="ghost" disabled={syncAllDisabled} aria-describedby={syncAllDisabled && rerunWhy ? rerunWhyId : undefined} onClick={askRerun}>
                  {rerunBusy ? "Starting…" : anyResult ? (plan.needsConfirm ? "Sync all again…" : "Sync all again") : syncActive ? "Syncing…" : "Sync all"}
                </Button>
              )
            }
            action={stripAction}
          />
        </div>
      )}

      {rerunError && !confirmRerun && (
        <div className="stack-gap">
          <Notice tone="error" role="alert" action={{ label: "Try again", onClick: () => void runAll() }}>
            {rerunError}
          </Notice>
        </div>
      )}
      {noRecordings ? (
        <div className="panel panel-body">
          <EmptyState
            icon="footage"
            title={project.master_audio ? "No footage yet" : "Nothing imported yet"}
            action={
              <Link className="btn primary" to={`/p/${project.id}/import`}>
                Go to Import
              </Link>
            }
          />
        </div>
      ) : (
        <LiveColourContext.Provider value={liveColour}>
        <div className="sync-split">
          {selected === ALL && allOffered && (
            <SyncAll project={project} groups={cams} attention={new Set(attentionRows.map((r) => r.recording.id))} away={offline} headingRef={headingRef} onOpen={open} />
          )}
          {sel && (
            <SyncInspector
              key={sel.recording.id}
              project={project}
              camera={sel.camera}
              recording={sel.recording}
              sync={sel.sync}
              queue={queues.state(sel.recording.id)}
              syncJob={sel.syncJob}
              readOnly={readOnly}
              away={offline}
              onNudge={(d) => history.nudge(sel.recording.id, d)}
              onRetryNudge={() => queues.retry(sel.recording.id)}
              onDismissNudge={() => queues.dismiss(sel.recording.id)}
              refetch={refetch}
              upsertJob={upsertJob}
              headingRef={headingRef}
              next={next}
              onNext={open}
              parts={parts}
              onPart={openPart}
              fixing={fixing === sel.recording.id}
              onFixing={(on) => setFixing(on ? sel.recording.id : null)}
            />
          )}
          <Panel className="sync-pane" title={hasRooms ? "Cameras and room sound" : "Cameras"}>
            <SyncTable rows={rows} project={project} selected={selected} fixing={fixing} onSelect={select} onOpen={open} onLooksOff={looksOff} all={allOffered} />
          </Panel>
        </div>
        </LiveColourContext.Provider>
      )}

      <Tour id="sync" steps={SYNC_TOUR} open={tour.open} onClose={tour.close} focusOnOpen={tour.focusOnOpen} />
      {confirmRerun && (
        <ConfirmDialog
          title="Sync all again?"
          confirmLabel="Sync all again"
          busyLabel="Starting…"
          busy={rerunBusy}
          error={rerunError}
          onConfirm={() => void runAll()}
          onCancel={() => {
            setConfirmRerun(false);
            setRerunError(null);
          }}
        >
          <Lines lines={rerunConfirmLines(plan)} />
        </ConfirmDialog>
      )}
      {gateOpen && (
        <ConfirmDialog
          title={continueGateTitle(gateItems, hasRooms)}
          confirmLabel="Continue"
          cancelLabel={gateItems.length === 1 ? "Check it" : "Check them"}
          tone="default"
          onConfirm={() => {
            setGateOpen(false);
            toNext();
          }}
          onCancel={() => {
            setGateOpen(false);
            if (gateRows[0]) open(gateRows[0].recording.id);
          }}
        >
          <Lines lines={continueGateLines(gateItems)} />
        </ConfirmDialog>
      )}
    </LiveJobs>
  );
}

/** Short lines in a dialog's body (one <p>): one per line, no sentences. */
function Lines({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((l, i) => (
        <span key={i} className="dialog-line">
          {l}
          {i < lines.length - 1 && <br />}
        </span>
      ))}
    </>
  );
}
