/** Aiming the angles of a 360 camera: a page of Import, opened from a tile on its card. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { Camera, SphereView } from "../api/types";
import { addAngle, angleChip } from "../components/CameraAngles";
import { CameraRole, useCameraSave } from "../components/CameraRole";
import { TimeBar } from "../components/CheckPointStrip";
import { ColourCanvas } from "../components/ColourCanvas";
import { NameField } from "../components/NameField";
import { AnglePicture, SphereStrip, sphereSrc, useSphereImage } from "../components/Sphere";
import { useAimHand } from "../components/useAimHand";
import { FollowNote, PickRow } from "../components/cuts/AimSection";
import { PICK_TIP } from "../components/clips/VerticalWindow";
import { followed, followsIn, leadRec, placeIn, through } from "../lib/aim";
import { useFollows } from "../lib/useFollows";
import { useColour } from "../lib/colour";
import { cameraColor } from "../lib/edit";
import { pickDj, unpickDj } from "../lib/djPick";
import { describeError } from "../lib/errors";
import { importNext } from "../lib/importNext";
import { liveColours } from "../lib/liveColour";
import { NAME_LIMIT } from "../lib/path";
import { usePlayKey } from "../lib/playKey";
import { SettingStepsContext } from "../lib/settingSteps";
import { anglesOf, cameraName, cameraView, is360, leadId, MOST_ANGLES, sameView, WIDTHS, widthOf, withWidth, type Width } from "../lib/sphere";
import { outAndBack } from "../lib/takeOut";
import { formatTimecode } from "../lib/timecode";
import { useImportHistory } from "../lib/useImportHistory";
import { useProjectCore } from "../lib/useProject";
import { NextStepButton } from "../shell/NextStep";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { MenuButton } from "../ui/Menu";
import { Panel } from "../ui/Panel";
import { Segmented } from "../ui/Segmented";

const ASPECT = 16 / 9;
/** Keys and the wheel save once they rest, as one step of Undo. */
const REST_MS = 400;
/** Where each angle looks while it is aimed: on screen at once, saved when the hand lets go. */
function useAiming(projectId: string, cameras: Camera[], save: (label: string, apply: () => Promise<boolean>, revert: () => Promise<boolean>) => Promise<unknown>, onChanged: () => Promise<unknown>) {
  const [drafts, setDrafts] = useState<Record<string, SphereView>>({});
  const [error, setError] = useState<string | null>(null);
  const now = useRef(drafts);
  /** what was last sent, until the project says so too */
  const sent = useRef<Record<string, SphereView>>({});
  const rest = useRef<{ id: string; timer: number } | null>(null);
  const live = useRef({ cameras, save, onChanged });
  live.current = { cameras, save, onChanged };

  const show = useCallback((id: string, view: SphereView | null) => {
    const next = { ...now.current };
    if (view) next[id] = view;
    else delete next[id];
    now.current = next;
    setDrafts(next);
  }, []);
  const saved = useCallback((id: string) => {
    const cam = live.current.cameras.find((c) => c.id === id);
    return sent.current[id] ?? (cam ? cameraView(cam) : null);
  }, []);
  const viewOf = (cam: Camera) => drafts[cam.id] ?? cameraView(cam);

  const commit = useCallback(
    (id: string) => {
      const view = now.current[id];
      const was = saved(id);
      const name = live.current.cameras.find((c) => c.id === id)?.label;
      if (!view || !was || !name) return;
      if (sameView(view, was)) return show(id, null);
      const put = async (to: SphereView) => {
        sent.current[id] = to;
        show(id, to);
        try {
          await api.aimAngle(projectId, id, to);
          await live.current.onChanged().catch(() => undefined);
          return true;
        } finally {
          if (sent.current[id] === to) delete sent.current[id];
          if (now.current[id] === to) show(id, null);
        }
      };
      setError(null);
      sent.current[id] = view;
      live.current.save(`Aim ${name}`, () => put(view), () => put(was)).catch((e) => setError(describeError(e, "Couldn't save where it looks. Try again.")));
    },
    [projectId, saved, show],
  );
  const flush = useCallback(() => {
    if (!rest.current) return;
    window.clearTimeout(rest.current.timer);
    const { id } = rest.current;
    rest.current = null;
    commit(id);
  }, [commit]);
  /** by a key or the wheel: saved when they rest */
  const step = useCallback(
    (id: string, to: (v: SphereView) => SphereView) => {
      if (rest.current && rest.current.id !== id) flush();
      const from = now.current[id] ?? saved(id);
      if (!from) return;
      show(id, to(from));
      if (rest.current) window.clearTimeout(rest.current.timer);
      rest.current = { id, timer: window.setTimeout(flush, REST_MS) };
    },
    [flush, saved, show],
  );
  useEffect(() => flush, [flush]);
  return { viewOf, show, commit, step, flush, error };
}

/** The camera's previews, one after another, as one stretch of time. */
function usePlayback(lead: Camera | null) {
  const recs = useMemo(() => lead?.recordings ?? [], [lead?.recordings]);
  const total = recs.reduce((s, r) => s + r.duration_s, 0);
  // where Import's picture of it is from, so the video starts on the picture that is up already
  const [at, setAt] = useState(() => (recs[0]?.duration_s ?? 0) / 3);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  let start = 0;
  let i = 0;
  while (i < recs.length - 1 && at >= start + recs[i].duration_s) start += recs[i++].duration_s;
  const rec = recs[i] ?? null;
  const src = rec?.proxy_path ? rec.id : null;
  const local = at - start;
  const can = !!src && failed !== src;

  // put on its time, unless the time came from it
  useEffect(() => {
    const v = video.current;
    if (v && Math.abs(v.currentTime - local) > 0.05 && (v.paused || Math.abs(v.currentTime - local) > 0.6)) v.currentTime = local;
  }, [local, src]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (playing) void v.play()?.catch(() => setPlaying(false));
    else v.pause();
  }, [playing, src]);
  useEffect(() => {
    if (!can) setPlaying(false);
  }, [can]);
  const props = {
    ref: video,
    muted: true,
    playsInline: true,
    preload: "auto",
    onLoadedMetadata: () => {
      if (!video.current) return;
      video.current.currentTime = local;
      if (playing) void video.current.play()?.catch(() => setPlaying(false));
    },
    onTimeUpdate: () => {
      const v = video.current;
      if (v && !v.paused && !v.seeking) setAt(start + v.currentTime);
    },
    onEnded: () => {
      if (i < recs.length - 1) setAt(start + (rec?.duration_s ?? 0));
      else setPlaying(false);
    },
    onError: () => setFailed(src),
  } as const;
  return { rec, local, at, total, seek: (t: number) => setAt(Math.max(0, Math.min(total, t))), playing: playing && can, toggle: () => setPlaying((p) => !p), can, failed: !!src && failed === src, props };
}

export default function AnglesScreen() {
  const { project, jobs, refetch, readOnly } = useProjectCore();
  const { camId = "" } = useParams();
  const navigate = useNavigate();
  const { steps, said } = useImportHistory(readOnly);
  const home = `/p/${project.id}/import`;
  const cam = project.cameras.find((c) => c.id === camId && is360(c)) ?? null;
  // the angle that was here can go (an undo, another window): its camera's first one takes its place
  const last = useRef<string | null>(null);
  if (cam) last.current = leadId(cam);
  const lead = project.cameras.find((c) => c.id === last.current && is360(c)) ?? null;
  const angles = useMemo(() => (lead ? anglesOf(project.cameras, lead.id) : []), [project.cameras, lead]);
  const [turning, setTurning] = useState<Record<string, boolean>>({});

  const aiming = useAiming(project.id, project.cameras, steps.save, refetch);
  const { viewOf, show, commit, step, flush } = aiming;
  const src = lead ? sphereSrc(project.id, lead) : null;
  const image = useSphereImage(src);
  const play = usePlayback(lead);
  usePlayKey(play.can ? play.toggle : null);
  const { view: colourView } = useColour(project.id);
  const colours = useMemo(() => liveColours(project.id, colourView), [project.id, colourView]);

  // a 360 camera that follows the DJ: what shows is the view turned with them
  const { paths, again, refresh } = useFollows(project.id, useMemo(() => followsIn(angles, []), [angles]));
  const following = !!cam && (turning[cam.id] ?? !!cam.follow);
  const found = cam && following && play.rec ? paths(cam.recordings.find((r) => leadRec(r) === play.rec!.id)?.id ?? "", cameraView(cam)) : null;
  const path = found?.path ?? null;
  const shown = useCallback((v: SphereView, t: number) => (path ? followed(path, v, t) : v), [path]);
  const from = useRef<{ id: string; view: SphereView; t: number } | null>(null);
  const put = (v: SphereView) => from.current && show(from.current.id, through(path, from.current.view, from.current.t, () => v));
  const [error, setError] = useState<string | null>(null);
  const airRec = cam?.recordings.find((r) => leadRec(r) === play.rec?.id) ?? null;
  // "this is the DJ": the next click on the picture picks them
  const [pickOn, setPickOn] = useState<string | null>(null);
  const picking = !!cam && !!path && pickOn === cam.id;
  const setPicking = (on: boolean) => {
    flush();
    if (on && play.playing) play.toggle();
    setPickOn(on && cam ? cam.id : null);
  };
  const sayDj = (done: Promise<void>) => {
    setPickOn(null);
    setError(null);
    done.catch((e) => setError(describeError(e, "Couldn't save who the DJ is. Try again.")));
  };
  const hand = useAimHand({
    off: !cam || readOnly,
    aspect: ASPECT,
    grab: () => {
      if (!cam) return null;
      flush();
      // it stands still while it is aimed: the DJ would walk away under the hand
      if (path && play.playing) play.toggle();
      from.current = { id: cam.id, view: viewOf(cam), t: play.local };
      return shown(from.current.view, play.local);
    },
    show: put,
    commit: () => from.current && commit(from.current.id),
    cancel: () => from.current && show(from.current.id, null),
    step: (to) => cam && step(cam.id, (v) => through(path, v, play.local, to)),
    pick: picking
      ? (at) => {
          if (!at || !airRec) return setPickOn(null);
          sayDj(pickDj(project.id, cam, airRec, play.local, placeIn(shown(viewOf(cam), play.local), ASPECT, at.x, at.y), steps.save, refresh));
        }
      : null,
  });
  const setFollow = (on: boolean) => {
    if (!cam || on === following) return;
    flush();
    // as it was just aimed: the project may not have that yet
    const [id, was] = [cam.id, { view: viewOf(cam), follow: !!cam.follow }];
    const to = { view: on ? was.view : shown(was.view, play.local), follow: on };
    const send = async (x: typeof was) => {
      setTurning((all) => ({ ...all, [id]: x.follow }));
      try {
        await api.aimAngle(project.id, id, x.view, x.follow);
        await refetch().catch(() => undefined);
        return true;
      } finally {
        setTurning(({ [id]: _, ...rest }) => rest);
      }
    };
    setError(null);
    steps.save(`${on ? "Follow the DJ with" : "Hold"} ${cam.label}${on ? "" : " still"}`, () => send(to), () => send(was)).catch((e) => setError(describeError(e, "Couldn't change the camera. Try again.")));
  };

  const [adding, setAdding] = useState(false);
  const go = (id: string) => {
    flush();
    navigate(`${home}/angles/${id}`, { replace: true });
  };
  const add = async () => {
    if (!lead) return;
    flush();
    setAdding(true);
    setError(null);
    try {
      const made = await addAngle(steps, project.id, lead.id, refetch);
      if (made) go(made.id);
    } catch (e) {
      setError(describeError(e, "Couldn't add an angle. Try again."));
    } finally {
      setAdding(false);
    }
  };
  const remove = async () => {
    if (!cam) return;
    const i = angles.findIndex((c) => c.id === cam.id);
    const next = angles[i + 1] ?? angles[i - 1];
    const { out, back } = outAndBack(project.id, async () => [(await api.deleteCamera(project.id, cam.id)).removed], refetch);
    setError(null);
    try {
      go(next.id);
      await steps.change(`Remove ${cam.label}`, async () => ((await out()) ? { undo: back, redo: out, said: `Removed ${cam.label}` } : null));
    } catch (e) {
      setError(describeError(e, "Couldn't remove the angle. Try again."));
    }
  };

  const base = cam ? viewOf(cam) : null;
  const looks = useMemo(() => (base && path ? (t: number) => shown(base, t) : base), [base, path, shown]);
  if (!cam || !base) return <Navigate to={lead ? `${home}/angles/${lead.id}` : home} replace />;
  const view = base;
  const still = shown(view, play.local);
  const next = importNext(project, jobs);
  const fps = project.settings.fps ?? play.rec?.media[0]?.fps ?? { num: 30, den: 1 };
  const why = play.failed ? "Couldn't play the preview." : !play.can ? "The preview isn't ready yet" : null;
  return (
    <SettingStepsContext.Provider value={steps}>
      <h1 className="sr-only">{`Angles of ${cameraName(cam)}`}</h1>
      <p className="sr-only" role="status">
        {said}
      </p>
      <NextStepButton name={next.name} disabled={!next.ready} reason={next.reason} onClick={() => navigate(`/p/${project.id}/${next.path}`)} />
      <div className="angles">
        <div className="angles-stage">
          <div className="angles-pic">
            { }
            <div
              className={`angles-view${hand.grabbing ? " grabbing" : ""}${picking ? " picking" : ""}`}
              role="group"
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the arrow keys aim it
              tabIndex={0}
              aria-label={`${cam.label} picture. ${picking ? `${PICK_TIP}. Enter picks who is in the middle, Escape stops.` : "The arrow keys aim it, plus and minus zoom."}`}
              {...hand.picture}
            >
              <AnglePicture projectId={project.id} camera={cam} image={image} view={still} />
              {play.rec && play.can && (
                <div className="angles-video" key={play.rec.id}>
                  <video {...play.props} src={api.proxyUrl(project.id, play.rec.id)} aria-hidden="true" />
                  <ColourCanvas cube={colours[play.rec.id]?.preview ?? null} view={looks} still={cameraView(cam)} />
                </div>
              )}
              <span className="angles-tag name">
                {angleChip(project.cameras, cam.id)}
                {cam.label}
              </span>
              {!readOnly && <span className="angles-tag hint-tag">{picking ? PICK_TIP : "Drag to aim, scroll to zoom"}</span>}
            </div>
          </div>
          <div className="panel angles-transport">
            <IconButton label={play.playing ? "Pause" : "Play"} title={why ?? `${play.playing ? "Pause" : "Play"} (Space)`} disabled={!play.can} onClick={play.toggle}>
              <Icon name={play.playing ? "pause" : "play"} />
            </IconButton>
            {why ? (
              <span className="t-label muted">{why}</span>
            ) : (
              <>
                <span className="t-data">{formatTimecode(play.at, fps)}</span>
                <TimeBar value={play.at} durationS={play.total} label="Time in the recording" bigStep={60} onPick={play.seek} />
              </>
            )}
          </div>
          <SphereStrip
            src={src}
            selected={cam.id}
            onLook={readOnly ? undefined : hand.onLook}
            angles={[...angles].sort((a, b) => Number(a.id === cam.id) - Number(b.id === cam.id)).map((c) => ({ id: c.id, view: viewOf(c), color: cameraColor(project.cameras, c.id) }))}
          />
        </div>
        <Panel
          title="Angles"
          className="angles-panel"
          actions={<MenuButton label={`Actions for ${cam.label}`} trigger="more" triggerClass="btn ghost" disabled={readOnly} items={[{ label: "Remove angle", danger: true, disabled: angles.length < 2, onSelect: () => void remove() }]} />}
          foot={
            <Button
              variant="primary"
              size="lg"
              onClick={() => {
                flush();
                navigate(home);
              }}
            >
              Done
            </Button>
          }
        >
          <div className="angles-list" role="group" aria-label={`Angles of ${cameraName(cam)}`}>
            {angles.map((c) => (
              <button key={c.id} type="button" className="angle-row" aria-pressed={c.id === cam.id} onClick={() => go(c.id)}>
                <AnglePicture projectId={project.id} camera={c} image={image} view={viewOf(c)} />
                {angleChip(project.cameras, c.id)}
                <span className="angle-row-name">{c.label}</span>
              </button>
            ))}
            {angles.length < MOST_ANGLES && (
              <Button disabled={adding || readOnly} onClick={() => void add()}>
                <Icon name="add" />
                {adding ? "Adding…" : "Add angle"}
              </Button>
            )}
          </div>
          {(error ?? aiming.error) && (
            <p className="field-error" role="alert">
              {error ?? aiming.error}
            </p>
          )}
          <AngleSettings
            key={cam.id}
            cam={cam}
            width={widthOf(view)}
            follow={following}
            onFollow={setFollow}
            note={
              <>
                <FollowNote status={found?.status ?? null} onAgain={() => airRec && again({ recId: airRec.id, view: cameraView(cam) })} />
                {(found?.status === "found" || !!found?.picks?.length) && <PickRow picking={picking} picked={!!found?.picks?.length} disabled={readOnly || !play.can} onPicking={setPicking} onUnpick={() => sayDj(unpickDj(project.id, cam, found?.picks ?? [], steps.save, refresh))} />}
              </>
            }
            onWidth={(w) => {
              flush();
              show(cam.id, withWidth(view, w));
              commit(cam.id);
            }}
          />
        </Panel>
      </div>
    </SettingStepsContext.Provider>
  );
}

/** The picked angle's own: how wide, whether it follows the DJ, its name and what it shows. */
function AngleSettings({ cam, width, onWidth, follow, onFollow, note }: { cam: Camera; width: Width; onWidth: (w: Width) => void; follow: boolean; onFollow: (on: boolean) => void; note: ReactNode }) {
  const { project, refetch, readOnly } = useProjectCore();
  const { view, save, saveError } = useCameraSave(project.id, cam, refetch);
  return (
    <>
      <div className="angles-field">
        <h3>Width</h3>
        <Segmented label="Width" options={WIDTHS.map(({ value, label }) => ({ value, label }))} value={width} disabled={readOnly} onChange={onWidth} />
      </div>
      <div className="angles-field">
        <h3>Camera</h3>
        <Segmented label="Camera" options={[{ value: false, label: "Hold still" }, { value: true, label: "Follow the DJ" }]} value={follow} disabled={readOnly} onChange={onFollow} />
        {note}
      </div>
      <div className="angles-field">
        <h3>Name</h3>
        <NameField
          name={cam.label}
          placeholder={cam.label}
          ariaLabel="Angle name"
          maxLength={NAME_LIMIT}
          disabled={readOnly}
          onSave={(v) => {
            const to = v.trim();
            if (to && to !== cam.label) void save({ label: to }, "name", `Rename to ${to}`);
          }}
        />
      </div>
      <div className="angles-field">
        <h3>Shows</h3>
        <CameraRole project={project} camera={view} disabled={readOnly} save={save} prompt="Choose what this angle shows" />
      </div>
      {saveError && (
        <p className="field-error" role="alert">
          {saveError}
        </p>
      )}
    </>
  );
}
