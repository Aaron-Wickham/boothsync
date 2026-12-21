import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import ConfirmDialog from "../components/ConfirmDialog";
import { listOrder } from "../components/syncOrder";
import { useSteadyStats } from "../components/useSteadyStats";
import { useWindowDrag } from "../components/useWindowDrag";
import SyncInspector from "../components/SyncInspector";
import SyncTable, { type SyncRow } from "../components/SyncTable";
import { failedSyncTargets } from "../lib/attention";
import { describeError } from "../lib/errors";
import { useHelpTour } from "../lib/help";
import { latestJob, useJobStats } from "../lib/jobs";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { needsAttention } from "../lib/status";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { continueGateLines, continueGateTitle, type GateNeed, nextToReview, rerunConfirmLines, rerunPlan, reviewOrder, rowStatus, syncStrip } from "../lib/syncReview";
import { useNudgeQueues } from "../lib/useNudgeQueue";
import { useProjectContext } from "../lib/useProject";
import { EmptyState } from "../ui/EmptyState";
import { NextStepStrip } from "../ui/NextStepStrip";
import { Tour, useTour } from "../ui/Tour";
import { SYNC_TOUR } from "./syncTour";

const PANE_STEP = 16;

/** A px length token from DESIGN.md (`--sync-pane-min`, `--inspector-min`); 0 when the stylesheet isn't loaded. */
const pxToken = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;

const SYNC_LAYOUT_KEY = "boothsync:layout:sync";
type SyncLayout = { paneW: number | null; collapsed: boolean };
function readSyncLayout(): SyncLayout {
  try {
    const raw = localStorage.getItem(SYNC_LAYOUT_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<SyncLayout>) : {};
    return { paneW: typeof v.paneW === "number" && v.paneW > 0 ? v.paneW : null, collapsed: v.collapsed === true };
  } catch {
    return { paneW: null, collapsed: false };
  }
}
function writeSyncLayout(v: SyncLayout) {
  try {
    localStorage.setItem(SYNC_LAYOUT_KEY, JSON.stringify(v));
  } catch {
    /* storage off: the layout lasts this session only */
  }
}

export default function SyncReview() {
  const { project, jobs, refetch, upsertJob, readOnly } = useProjectContext();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const stats = useSteadyStats(useJobStats(jobs, project));
  const queues = useNudgeQueues(project, refetch);
  const failed = useMemo(() => failedSyncTargets(jobs), [jobs]);
  const syncActive = jobs.some((j) => j.kind === "sync" && (j.status === "queued" || j.status === "running"));
  const reasonId = useId();

  // ---- frozen order: set on load and when a re-run finishes, never while he works ----
  const [order, setOrder] = useState<string[]>(() => listOrder(project));
  const [resortPending, setResortPending] = useState(false);
  useEffect(() => {
    // Camera order, then time. While you work nothing already listed moves: new recordings slot in when the set of
    // recordings changes, and a sync that re-places them re-sorts once it has finished (below).
    const ids = new Set(project.cameras.flatMap((c) => c.recordings.map((r) => r.id)));
    setOrder((cur) => (cur.length === ids.size && cur.every((id) => ids.has(id)) ? cur : listOrder(project)));
  }, [project]);
  useEffect(() => {
    if (!resortPending || syncActive) return;
    setResortPending(false);
    void refetch().then((p) => p && setOrder(listOrder(p)));
  }, [resortPending, syncActive, refetch]);

  const rows: SyncRow[] = useMemo(() => {
    const byId = new Map(project.cameras.flatMap((c) => c.recordings.map((r) => [r.id, { camera: c, recording: r }] as const)));
    return order.flatMap((id) => {
      const hit = byId.get(id);
      return hit ? [{ ...hit, sync: queues.display(id), syncJob: latestJob(jobs, "sync", id) }] : [];
    });
  }, [order, project, jobs, queues]);

  // ---- selection (?rec= preselects; the first, most urgent row otherwise) ----
  const requested = params.get("rec");
  // the list is in the set's own order, so the row opened first is the one that needs you most (else the first)
  const firstToOpen = () => {
    const urgent = reviewOrder(project, failed)[0];
    return urgent && order.includes(urgent) && needsAttention(project.sync[urgent], failed.has(urgent)) ? urgent : (order[0] ?? null);
  };
  const [selected, setSelected] = useState<string | null>(() => (requested && order.includes(requested) ? requested : firstToOpen()));
  const selectedNeedsListen = !!selected && rowStatus(project.sync[selected], latestJob(jobs, "sync", selected)) === "needs_review";
  // the first-run tour points at Listen, Nudge and Accept: open it on its own only once a row that needs a listen is selected
  const tour = useTour("sync", selectedNeedsListen);
  useHelpTour("Show the Sync tour", tour.start);
  useEffect(() => {
    if (requested && requested !== selected && order.includes(requested)) setSelected(requested);
    // follow the URL only when it changes (a Timeline link), not on every selection
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested]);
  useEffect(() => {
    if (selected && !order.includes(selected)) setSelected(firstToOpen());
    else if (!selected && order.length) setSelected(firstToOpen());
    // firstToOpen reads the project as it is when the list or the selection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, selected]);
  const select = useCallback(
    (id: string) => {
      setSelected(id);
      setParams((p) => {
        const next = new URLSearchParams(p);
        next.set("rec", id);
        return next;
      }, { replace: true });
    },
    [setParams],
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const open = useCallback(
    (id: string) => {
      select(id);
      requestAnimationFrame(() => headingRef.current?.focus());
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
  const step = syncStrip({
    attention: attentionRows.length,
    needsOffset: attentionRows.filter((r) => statusOf(r) === "manual_required").length,
    failed: attentionRows.filter((r) => statusOf(r) === "failed").length,
    running: rows.filter((r) => statusOf(r) === "running").length,
    notSynced,
    unreachable: unsynced.length - notSynced,
    noMaster: !project.master_audio,
    etaMin: stats.etaMin,
  });
  // what the soft gate lists: everything that needs you, plus never-synced recordings Sync all can't reach
  const gateRows = [...attentionRows, ...unsynced.filter((r) => !reachable(r))];
  const gateNeed = (r: SyncRow): GateNeed => {
    if (!attentionRows.includes(r)) return "unreachable";
    const st = statusOf(r);
    return st === "manual_required" ? "offset" : st === "failed" ? "failed" : "listen";
  };
  // blocked (running or reachable never-synced) > soft gate > go. While attention > 0 the strip has no primary:
  // the inspector's Accept (or, after an accept, its "Next to review") is the accent one.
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
    ? "Read-only until the engine is back."
    : !project.master_audio
      ? null // the notice below says what to do
      : project.master_offline
        ? "Master audio is offline. Connect its drive."
      : syncActive
        ? null // the button says "Sync running…"
        : plan.count === 0
          ? plan.manualKept > 0
            ? "Nothing to sync: every recording is set by hand."
            : "Nothing to sync: no recording is online with media."
          : null;
  const askRerun = () => {
    setRerunError(null);
    if (plan.needsConfirm) setConfirmRerun(true);
    else void runAll();
  };

  // ---- continue (soft gate while anything needs you; blocked while syncing or never synced) ----
  const [gateOpen, setGateOpen] = useState(false);
  const toDrops = useCallback(() => navigate(`/p/${project.id}/drops`), [navigate, project.id]);
  const noRecordings = rows.length === 0;
  const tryContinue = useCallback(() => {
    if (noRecordings || continueMode === "blocked") return;
    if (continueMode === "gate") setGateOpen(true);
    else toDrops();
  }, [noRecordings, continueMode, toDrops]);

  // ---- resizable split ----
  // the list's width and whether it is folded away, kept on this Mac (storage may be off: then defaults)
  const [paneW, setPaneWRaw] = useState<number | null>(() => readSyncLayout().paneW);
  const [listCollapsed, setListCollapsedRaw] = useState<boolean>(() => readSyncLayout().collapsed);
  const setPaneW = (w: number | null) => {
    setPaneWRaw(w);
    writeSyncLayout({ paneW: w, collapsed: listCollapsed });
  };
  const setListCollapsed = (c: boolean) => {
    setListCollapsedRaw(c);
    writeSyncLayout({ paneW, collapsed: c });
  };
  const splitRef = useRef<HTMLDivElement>(null);
  // the recordings list sticks under the sticky strip, whose height follows its words: measure it
  const startDrag = useWindowDrag();
  const rerunWhyId = useId();
  // one observer while the strip is on screen (a callback ref), not a new one after every render
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!stripEl || typeof ResizeObserver === "undefined") return;
    const set = () => splitRef.current?.style.setProperty("--sync-strip-h", `${stripEl.getBoundingClientRect().height}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(stripEl);
    return () => ro.disconnect();
  }, [stripEl]);
  const paneLimits = () => {
    const min = pxToken("--sync-pane-min");
    const total = splitRef.current?.clientWidth ?? 0;
    return { min, max: total > 0 ? Math.max(min, total - pxToken("--inspector-min")) : Number.POSITIVE_INFINITY };
  };
  const clampPane = (w: number) => {
    const { min, max } = paneLimits();
    return Math.round(Math.min(max, Math.max(min, w)));
  };
  const onDividerKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const cur = paneW ?? splitRef.current?.querySelector(".sync-pane")?.clientWidth ?? 0;
    setPaneW(clampPane(cur + (e.key === "ArrowRight" ? PANE_STEP : -PANE_STEP)));
  };
  const onDividerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const left = splitRef.current?.getBoundingClientRect().left ?? 0;
    e.currentTarget.setPointerCapture(e.pointerId);
    startDrag({ move: (ev) => setPaneW(clampPane(ev.clientX - left)) });
  };

  // ---- screen keys: ↑ ↓ ⇧N ⌘↵ (inspector keys live in the inspector) ----
  const live = useRef({ rows, selected, select, tryContinue, attentionRows });
  live.current = { rows, selected, select, tryContinue, attentionRows };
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
        const next = k.rows[Math.max(0, Math.min(k.rows.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)))];
        if (next) {
          // the inspector remounts for the new row: keep focus on the list instead of dropping it to <body>
          if (e.target instanceof Element && e.target.closest(".inspector")) focusRowNext.current = true;
          k.select(next.recording.id);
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
  const next = nextRow ? { id: nextRow.recording.id, label: `${nextRow.camera.label} · ${stemText(recordingLabel(nextRow.recording, nextRow.camera, project))}` } : null;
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
  const continueButton = (
    <>
      {blockedReason && (
        <span id={reasonId} className="next-step-reason muted">
          {blockedReason}
        </span>
      )}
      <button
        type="button"
        className={continueMode !== "blocked" && step.action === "continue" ? "btn primary" : "btn"}
        disabled={continueMode === "blocked"}
        aria-describedby={blockedReason ? reasonId : undefined}
        onClick={tryContinue}
      >
        Continue to Drops
      </button>
    </>
  );

  return (
    <>
      <div className="sync-head">
        <h1>Sync</h1>
        <div className="right">
          {/* before any result, Sync all is the way forward, so it stays visible; once there are results it is a rare re-run, folded into ⋯ */}
          {headerSync && !anyResult && rerunReason && <span className="reason muted">{rerunReason}</span>}
          {headerSync && !anyResult && (
            <button type="button" className="btn ghost" disabled={syncAllDisabled} onClick={askRerun}>
              {rerunBusy ? "Starting…" : syncActive ? "Syncing…" : "Sync all"}
            </button>
          )}
          {/* one rare action: a plain quiet button, not a menu of one */}
          {anyResult && (rerunReason ?? (syncActive && !rerunBusy ? "A sync is running." : null)) && (
            <span id={rerunWhyId} className="reason muted">
              {rerunReason ?? "A sync is running."}
            </span>
          )}
          {anyResult && (
            <button type="button" className="btn ghost" disabled={syncAllDisabled} aria-describedby={syncAllDisabled ? rerunWhyId : undefined} onClick={askRerun}>
              {rerunBusy ? "Starting…" : "Sync all again…"}
            </button>
          )}
        </div>
      </div>
      {!noRecordings && (
        <div ref={setStripEl} className="sync-strip">
          <NextStepStrip title={step.title} secondary={stripAction ? continueButton : undefined} action={stripAction ?? continueButton}>
            {step.body}
          </NextStepStrip>
        </div>
      )}

      {rerunError && !confirmRerun && (
        <div className="notice error stack-gap" role="alert">
          <span className="grow">{rerunError}</span>
          <button type="button" className="btn" onClick={() => void runAll()}>
            Try again
          </button>
        </div>
      )}
      {noRecordings && !project.master_audio && (
        <div className="notice stack-gap" role="status">
          <span className="grow">Set the master audio on Import to sync.</span>
          <Link to={`/p/${project.id}/import`}>Go to Import</Link>
        </div>
      )}

      {noRecordings ? (
        <div className="panel panel-body">
          <EmptyState
            icon="footage"
            title="No footage yet"
            action={
              <Link className="btn" to={`/p/${project.id}/import`}>
                Go to Import
              </Link>
            }
          />
        </div>
      ) : (
        <div
          ref={splitRef}
          className={listCollapsed ? "sync-split list-collapsed" : "sync-split"}
          style={!listCollapsed && paneW ? { gridTemplateColumns: `${paneW}px auto minmax(0, 1fr)` } : undefined}
        >
          {listCollapsed ? (
            <button type="button" className="pane-rail" aria-expanded={false} aria-label="Show the recordings" title="Show the recordings" onClick={() => setListCollapsed(false)}>
              <span className="pane-rail-chev" aria-hidden="true">
                ›
              </span>
              <span className="pane-rail-name">{`Recordings · ${rows.length}`}</span>
            </button>
          ) : (
            <div className="panel sync-pane">
              <div className="row sync-pane-head">
                <span className="muted grow">Recordings</span>
                <button type="button" className="btn ghost icon-btn sm" aria-expanded={true} aria-label="Hide the recordings" title="Hide the recordings" onClick={() => setListCollapsed(true)}>
                  ‹
                </button>
              </div>
              <SyncTable rows={rows} project={project} selected={selected} onSelect={select} onOpen={open} />
            </div>
          )}
          {!listCollapsed && (
            <div
              className="divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the recordings list"
              title="Drag to resize · double-click to reset"
              aria-valuemin={Math.round(pxToken("--sync-pane-min"))}
              aria-valuemax={Number.isFinite(paneLimits().max) ? Math.round(paneLimits().max) : undefined}
              aria-valuenow={Math.round(paneW ?? splitRef.current?.querySelector(".sync-pane")?.clientWidth ?? pxToken("--sync-pane-min"))}
              tabIndex={0}
              onKeyDown={onDividerKey}
              onPointerDown={onDividerDown}
              onDoubleClick={() => setPaneW(null)}
            />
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
              etaMin={stats.etaMin}
              readOnly={readOnly}
              onNudge={(d) => queues.nudge(sel.recording.id, d)}
              onRetryNudge={() => queues.retry(sel.recording.id)}
              onDismissNudge={() => queues.dismiss(sel.recording.id)}
              refetch={refetch}
              upsertJob={upsertJob}
              headingRef={headingRef}
              next={next}
              onNext={open}
              continueMode={continueMode}
              continueReason={step.reason}
            />
          )}
        </div>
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
          title={continueGateTitle(gateItems)}
          confirmLabel="Continue"
          cancelLabel="Check them"
          tone="default"
          onConfirm={() => {
            setGateOpen(false);
            toDrops();
          }}
          onCancel={() => {
            setGateOpen(false);
            if (gateRows[0]) open(gateRows[0].recording.id);
          }}
        >
          <Lines lines={continueGateLines(gateItems)} />
        </ConfirmDialog>
      )}
    </>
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
