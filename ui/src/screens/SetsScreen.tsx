import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import type { EventSetView, MakeSetsBody } from "../api/types";
import ConfirmDialog from "../components/ConfirmDialog";
import SetCard from "../components/sets/SetCard";
import SetsTimeline from "../components/sets/SetsTimeline";
import { NothingYet } from "../components/timeline/NothingYet";
import { TransportLive } from "../components/timeline/LiveParts";
import { ProgramPicture } from "../components/timeline/PictureParts";
import type { CamChipInfo } from "../components/Lane";
import type { MasterState } from "../components/Timeline";
import { useMenuHandler } from "../lib/appMenu";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { describeError, jobErrorReason } from "../lib/errors";
import { inOrder, locked, missing, moveEdge, newSet, NOT_SYNCED, type Edge } from "../lib/eventSets";
import { fileSize } from "../lib/exportVideo";
import { LiveColourContext, liveColours } from "../lib/liveColour";
import { DEFAULT_FPS } from "../lib/timecode";
import { laneData, sliderToSpan, spanToSlider, timelineExtent, type View } from "../lib/timeline";
import { useColour } from "../lib/colour";
import { asks, useEvent } from "../lib/useEvent";
import { useMasterPeaks } from "../lib/useMasterPeaks";
import { useProjectCore, useProjectJobs } from "../lib/useProject";
import { useSetsKeys } from "../lib/useSetsKeys";
import { useTimelinePlayback } from "../lib/useTimelinePlayback";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Panel } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";

const everyCamera = () => null;
const projects = (n: number) => (n === 1 ? "1 project" : `${n} projects`);

/** What the engine asks before it makes the projects, and how to go on with the answer. */
type Ask = { kind: "look"; count: number; leftOut: number; go: () => void } | { kind: "space"; bytes: number; go: () => void };

/** An event's last step: mark each DJ's set on the night, choose its cameras, and make a project of each. */
export default function SetsScreen() {
  const { project, jobs, offline, readOnly, refetch } = useProjectCore();
  const live = useProjectJobs();
  const toast = useToast();
  const event = useEvent(
    project.id,
    useCallback((e) => void toast(describeError(e, "Couldn't save that. Try again.")), [toast]),
  );
  const { view: colourView } = useColour(project.id);
  const liveColour = useMemo(() => liveColours(project.id, colourView), [project.id, colourView]);

  const lanes = useMemo(() => laneData(project, jobs), [project, jobs]);
  const duration = project.master_audio?.duration_s ?? 0;
  const master: MasterState = !project.master_audio ? "unset" : project.master_offline ? "offline" : "ok";
  const raw = timelineExtent(duration, lanes);
  const extent = useMemo<View>(() => ({ start: raw.start, end: raw.end }), [raw.start, raw.end]);
  const fps = project.settings.fps ?? DEFAULT_FPS;
  const playback = useTimelinePlayback({ project, step: "cuts", lanes, extent, master, masterDuration: duration, offline, fps, frame: fps.den / fps.num, focus: everyCamera });
  const { playhead, playing, view, widthPx, minS, seekTo } = playback;
  const peaks = useMasterPeaks(project.id, master === "ok", view, duration, widthPx, project.master_audio ? `${project.master_audio.path} ${duration}` : "");
  const chips = useMemo(
    () => Object.fromEntries(project.cameras.map((c): [string, CamChipInfo] => [c.id, { n: cameraNumber(project.cameras, c.id) ?? 0, color: cameraColor(project.cameras, c.id), reuse: cameraReuses(project.cameras, c.id) }])),
    [project.cameras],
  );
  const [maximised, setMaximised] = useState<string | null>(null);
  const toggleMax = useCallback((id: string) => setMaximised((m) => (m === id ? null : id)), []);

  // ---- the sets, with the edge on the move where the pointer has it ----
  const [draft, setDraft] = useState<EventSetView | null>(null);
  const loaded = event.sets !== null;
  const sets = useMemo(() => inOrder(event.sets ?? []), [event.sets]);
  const shownSets = useMemo(() => (draft ? sets.map((s) => (s.id === draft.id ? draft : s)) : sets), [sets, draft]);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = sets.find((s) => s.id === picked) ?? null;
  useEffect(() => {
    if (!sets.some((s) => s.id === picked)) setPicked((sets.find((s) => !locked(s)) ?? sets[0])?.id ?? null);
  }, [sets, picked]);

  const { change } = event;
  const edit = useCallback((id: string, label: string, next: (s: EventSetView) => EventSetView, key?: string) => change(label, (all) => all.map((s) => (s.id === id && !locked(s) ? next(s) : s)), key), [change]);
  const moveTo = useCallback((id: string, edge: Edge, t: number, key?: string) => edit(id, edge === "start" ? "move a set's start" : "move a set's end", (s) => moveEdge(s, edge, t, duration), key), [edit, duration]);
  const add = useCallback(() => {
    if (!loaded || readOnly || master === "unset") return;
    const s = newSet(sets, playhead.get(), duration);
    if (!s) return void toast("There's no room for a set here.");
    change("add a set", (all) => [...all, s]);
    setPicked(s.id);
  }, [loaded, readOnly, master, sets, playhead, duration, change, toast]);
  // the message's Undo takes back the newest step: once that is another one than the delete, the message goes
  const offer = useRef<{ steps: unknown; away: () => void } | null>(null);
  const { steps } = event;
  useEffect(() => {
    const o = offer.current;
    if (!o) return;
    if (o.steps === null) o.steps = steps;
    else if (o.steps !== steps) {
      o.away();
      offer.current = null;
    }
  }, [steps]);
  const work = useRef<HTMLDivElement>(null);
  const deleted = useRef(false);
  const remove = useCallback(
    (s: EventSetView) => {
      if (locked(s)) return;
      offer.current?.away();
      change("delete a set", (all) => all.filter((x) => x.id !== s.id));
      offer.current = { steps: null, away: toast(`Deleted ${s.name}`, { action: { label: "Undo", onClick: event.history.undo } }) };
      deleted.current = true;
    },
    [change, toast, event.history.undo],
  );
  // the pressed button went with its set: the keyboard goes on from the card that opens instead
  useEffect(() => {
    if (!deleted.current || sets.some((s) => s.id === picked) !== sets.length > 0) return;
    deleted.current = false;
    if (document.activeElement !== document.body) return;
    const at = (sel: string) => work.current?.querySelector<HTMLElement>(sel);
    (at(".set-card[data-open]") ?? at(".sets-new"))?.focus({ preventScroll: true });
  }, [sets, picked]);
  const openCard = (s: EventSetView) => {
    setPicked(s.id);
    const t = playhead.get();
    if (t < s.start || t > s.end) seekTo(s.start);
  };

  // ---- making the projects ----
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const asking = useRef(false);
  const go = async (send: (body: MakeSetsBody) => Promise<void>, body: MakeSetsBody = {}) => {
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    setAsk(null);
    try {
      await send(body);
    } catch (e) {
      const q = asks(e);
      if (q?.kind === "look") setAsk({ ...q, go: () => void go(send, { ...body, sure: true }) });
      else if (q?.kind === "space") setAsk({ ...q, go: () => void go(send, { ...body, copy_ok: true }) });
      else toast(describeError(e, "Couldn't make the projects. Try again."));
    } finally {
      asking.current = false;
      setBusy(false);
    }
  };
  const toMake = sets.filter((s) => !locked(s));
  const making = sets.filter((s) => s.state === "making");
  const blocked = toMake.map((s) => ({ s, why: missing(s, lanes, duration) })).find((x) => x.why);
  const why = !sets.length ? "Mark a set first" : blocked ? `${blocked.s.name}: ${blocked.why}` : null;
  const progressOf = (s: EventSetView) => live.find((j) => j.kind === "split" && j.target === s.id && j.status === "running")?.progress ?? null;

  // ---- one set after all ----
  const [leaving, setLeaving] = useState(false);
  const oneSet = async () => {
    setLeaving(false);
    setBusy(true);
    try {
      await api.undoEvent(project.id);
      await refetch(); // no longer an event: ProjectShell goes on to Drops
    } catch (e) {
      toast(describeError(e, "Couldn't change that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  useSetsKeys({ playback, lanes, sets, duration, history: event.history, add, remove: selected && !locked(selected) ? () => remove(selected) : null, maximised, restore: () => setMaximised(null) });
  useMenuHandler("edit.undo", event.history.undoLabel ? event.history.undo : null);
  useMenuHandler("edit.redo", event.history.redoLabel ? event.history.redo : null);

  const span = view.end - view.start;
  const maxS = extent.end - extent.start;
  return (
    <LiveColourContext.Provider value={liveColour}>
      <div className="tl-screen sets-screen">
        <h1 className="sr-only">Sets</h1>
        <span className="sr-only" aria-live="polite">
          {playback.spoken}
        </span>
        {master === "ok" && <audio ref={playback.audioRef} src={api.masterUrl(project.id)} preload="auto" />}
        <NothingYet projectId={project.id} master={master} cameras={lanes.length} clipGone={false} wantsCamera={false} />
        <div ref={work} className="tl-work sets-work" data-panel="open">
          {lanes.length > 0 && (
            <div className="ws-pic">
              <div className="ws-video">
                <ProgramPicture
                  playhead={playhead}
                  lanes={lanes}
                  projectId={project.id}
                  sync={project.sync}
                  outputAspect={project.settings.width / project.settings.height || 16 / 9}
                  selectedCam={null}
                  maximised={maximised}
                  onSelect={toggleMax}
                  onToggleMax={toggleMax}
                  events={playback.events}
                  mode="cameras"
                  programAt={null}
                  chips={chips}
                  fx={playback.fx}
                  fxOn={false}
                  frame={null}
                  opacityAt={null}
                />
              </div>
            </div>
          )}
          <div className="ws-trans">
            <TransportLive
              playhead={playhead}
              playing={playing}
              duration={duration}
              from={playback.clockFrom}
              whole="Fit the whole night"
              fps={fps}
              blocked={playback.playBlocked}
              onRetryLoad={playback.loadError && master === "ok" ? playback.retryLoad : null}
              note={playback.playError ? "Couldn't play the music. Press Play to try again." : playback.masterBuffering ? "Loading the music…" : null}
              onToggle={playback.toggle}
              zoomPos={spanToSlider(span, minS, maxS)}
              visibleS={span}
              onZoomPos={(pos) => playback.zoomAtPlayhead(span / sliderToSpan(pos, minS, maxS))}
              onFit={playback.fit}
              canZoom={maxS > minS}
              history={event.history}
              end={
                <Button className="sets-new" aria-keyshortcuts="S" title="New set here (S)" disabled={!loaded || readOnly || master === "unset"} onClick={add}>
                  <Icon name="add" />
                  New set here
                </Button>
              }
            />
          </div>
          <div className="ws-tl">
            <SetsTimeline
              lanes={lanes}
              chips={chips}
              sets={shownSets}
              selected={picked}
              onSelect={setPicked}
              onDraft={setDraft}
              onEdge={moveTo}
              onEdgeDrag={playback.onEdgeDrag}
              master={master}
              masterDuration={duration}
              peaks={peaks}
              view={view}
              extent={extent}
              widthPx={widthPx}
              onWidth={playback.setWidthPx}
              onZoomAt={playback.zoomAround}
              onPan={playback.pan}
              onScrub={playback.onScrub}
              playhead={playhead}
              playing={playing}
              fps={fps}
            />
          </div>
          <Panel
            title="Sets"
            className="sets-panel"
            count={loaded ? sets.length : null}
            foot={
              loaded && (toMake.length > 0 || !sets.length || making.length > 0) ? (
                <>
                  {toMake.length || !sets.length ? (
                    <Button variant={why ? "secondary" : "primary"} size="lg" disabled={!!why || readOnly} busy={busy} busyLabel="Making the projects…" aria-label={why && toMake.length ? `Make ${projects(toMake.length)}. ${why}` : undefined} onClick={() => void go(event.make)}>
                      {why ?? `Make ${projects(toMake.length)}`}
                    </Button>
                  ) : (
                    <Button size="lg" disabled>
                      Making {projects(making.length)}…
                    </Button>
                  )}
                  {blocked?.why === NOT_SYNCED && (
                    <Link className="btn" to={`/p/${project.id}/sync`}>
                      Go to Sync
                    </Link>
                  )}
                  {!sets.some(locked) && (
                    <Button variant="ghost" disabled={busy || readOnly} title="Turns the event back into one set" onClick={() => (sets.length ? setLeaving(true) : void oneSet())}>
                      This is one set
                    </Button>
                  )}
                </>
              ) : undefined
            }
          >
            {event.failed && (
              <Notice tone="error" role="alert" action={{ label: "Try again", onClick: () => void event.reload() }}>
                Couldn't load the sets.
              </Notice>
            )}
            {!loaded && !event.failed && (
              <div className="set-cards">
                <span className="sr-only">Loading the sets</span>
                <Skeleton height="calc(2 * var(--ctl-h))" />
                <Skeleton height="calc(2 * var(--ctl-h))" />
              </div>
            )}
            {loaded && !sets.length && <p className="muted sets-how">Play to where the first set starts, then press New set here.</p>}
            <ol className="plain set-cards">
              {shownSets.map((s, i) => (
                <SetCard
                  key={s.id}
                  n={i + 1}
                  set={s}
                  sets={shownSets}
                  lanes={lanes}
                  chips={chips}
                  open={s.id === picked}
                  playhead={playhead}
                  progress={progressOf(s)}
                  why={s.state === "failed" ? jobErrorReason({ error: s.error, error_code: s.error_code ?? undefined, retryable: true }) : null}
                  busy={busy || readOnly}
                  onOpen={() => openCard(s)}
                  onName={(name) => edit(s.id, "rename a set", (x) => ({ ...x, name: name.trim() }))}
                  onEdge={(edge, t) => moveTo(s.id, edge, t)}
                  onCamera={(id, on) => edit(s.id, on ? "turn a camera on" : "turn a camera off", (x) => ({ ...x, cameras: { ...x.cameras, [id]: on } }))}
                  onDelete={() => remove(s)}
                  onRetry={() => void go(event.make)}
                  onPutBack={() => void go(() => event.putBack(s.id))}
                  onMakeAgain={() => void go((body) => event.makeAgain(s.id, body))}
                />
              ))}
            </ol>
          </Panel>
        </div>
        {ask?.kind === "look" && (
          <Dialog
            title={ask.count === 1 ? "1 recording still needs a look" : `${ask.count} recordings still need a look`}
            onClose={() => setAsk(null)}
            initialFocus="a.primary"
            actions={
              <>
                <Button onClick={ask.go}>Make them anyway</Button>
                <Link className="btn primary" to={`/p/${project.id}/sync`}>
                  Go to Sync
                </Link>
              </>
            }
          >
            <p>Line them up once here, and every set gets them in time.</p>
            {ask.leftOut > 0 && <p>{ask.leftOut === 1 ? "1 has no place in the music yet, and won't be in any set." : `${ask.leftOut} have no place in the music yet, and won't be in any set.`}</p>}
          </Dialog>
        )}
        {ask?.kind === "space" && (
          <ConfirmDialog title={`Use ${fileSize(ask.bytes)} more on this drive?`} confirmLabel={`Use ${fileSize(ask.bytes)}`} tone="default" onConfirm={ask.go} onCancel={() => setAsk(null)}>
            This drive can't share previews between projects, so each set gets its own copies.
          </ConfirmDialog>
        )}
        {leaving && (
          <ConfirmDialog title="Turn this back into one set?" confirmLabel="This is one set" onConfirm={() => void oneSet()} onCancel={() => setLeaving(false)}>
            The {sets.length === 1 ? "set" : `${sets.length} sets`} you marked will be deleted. Your files stay.
          </ConfirmDialog>
        )}
      </div>
    </LiveColourContext.Provider>
  );
}
