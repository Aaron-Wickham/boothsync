import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import Timeline, { type MasterState } from "../components/Timeline";
import Transport from "../components/Transport";
import VideoGrid from "../components/VideoGrid";
import { attentionCount } from "../lib/attention";
import { PlaybackController, type Clock, type Follower, type FollowerVideo } from "../lib/playback";
import { isTyping, modalOpen } from "../lib/shortcuts";
import { formatTimecode } from "../lib/timecode";
import {
  activeBlock,
  clampView,
  coverageEdges,
  followView,
  laneData,
  minSpan,
  nextEdge,
  panBy,
  sliderToSpan,
  spanToSlider,
  throttle,
  timelineExtent,
  zoomAt,
  type View,
} from "../lib/timeline";
import { useMasterPeaks } from "../lib/useMasterPeaks";
import { useProjectContext } from "../lib/useProject";

/** Followers seek at most this often while he drags the playhead. */
const SCRUB_THROTTLE_MS = 100;
const J_BACK_S = 5;
const ZOOM_STEP = 2;
const DEFAULT_FPS = { num: 30, den: 1 };

/**
 * A <video> as the controller sees it. play() is fire-and-forget: a play interrupted by a pause or a
 * seek rejects, and the next tick simply asks again.
 */
function mediaAdapter(el: HTMLVideoElement): FollowerVideo {
  return {
    get currentTime() {
      return el.currentTime;
    },
    set currentTime(v: number) {
      el.currentTime = v;
    },
    get playbackRate() {
      return el.playbackRate;
    },
    set playbackRate(v: number) {
      el.playbackRate = v;
    },
    get paused() {
      return el.paused;
    },
    get seeking() {
      return el.seeking;
    },
    play: () => void el.play()?.catch(() => {}),
    pause: () => el.pause(),
  };
}

export default function TimelineScreen() {
  const { project, jobs } = useProjectContext();
  const fps = project.settings.fps ?? DEFAULT_FPS;
  const frame = fps.den / fps.num;
  const lanes = useMemo(() => laneData(project, jobs), [project, jobs]);
  const masterDuration = project.master_audio?.duration_s ?? 0;
  const master: MasterState = !project.master_audio ? "unset" : project.master_offline ? "offline" : "ok";
  const extent = useMemo(() => timelineExtent(masterDuration, lanes), [masterDuration, lanes]);
  const outputAspect = project.settings.width / project.settings.height || 16 / 9;
  const attention = attentionCount(project, jobs);

  // ---- clock: the master <audio>; a plain object when there is none (seeking still moves the cameras) ----
  const audio = useRef<HTMLAudioElement>(null);
  const fallback = useRef({ t: 0 });
  const clock = useMemo<Clock>(
    () => ({
      get currentTime() {
        return audio.current ? audio.current.currentTime : fallback.current.t;
      },
      set currentTime(v: number) {
        if (audio.current) audio.current.currentTime = v;
        else fallback.current.t = v;
      },
      get paused() {
        return audio.current ? audio.current.paused : true;
      },
    }),
    [],
  );
  const controller = useMemo(() => new PlaybackController(clock, []), [clock]);

  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [spoken, setSpoken] = useState("");
  const spokenFlip = useRef(false);

  // ---- followers: one <video> per recording with a proxy, registered by the grid ----
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const lanesRef = useRef(lanes);
  lanesRef.current = lanes;
  const rebuildFollowers = useCallback(() => {
    const list: Follower[] = [];
    for (const l of lanesRef.current)
      for (const b of l.blocks) {
        const el = videos.current.get(b.recId);
        const sync = project.sync[b.recId];
        const rec = l.camera.recordings.find((r) => r.id === b.recId);
        if (el && sync && rec) list.push({ recId: b.recId, sync, duration: rec.duration_s, video: mediaAdapter(el) });
      }
    controller.setFollowers(list);
  }, [controller, project.sync]);
  const register = useCallback(
    (recId: string, el: HTMLVideoElement | null) => {
      if (el) {
        const fresh = videos.current.get(recId) !== el;
        videos.current.set(recId, el);
        rebuildFollowers();
        if (fresh) controller.seekFollowers(clock.currentTime);
      } else {
        videos.current.delete(recId);
        rebuildFollowers();
      }
    },
    [rebuildFollowers, controller, clock],
  );
  useEffect(() => {
    rebuildFollowers();
    controller.seekFollowers(clock.currentTime);
  }, [lanes, rebuildFollowers, controller, clock]);

  // ---- view: null = fit the whole set ----
  const [widthPx, setWidthPx] = useState(0);
  const [explicitView, setExplicitView] = useState<View | null>(null);
  const view = explicitView ? clampView(explicitView, extent) : extent;
  const minS = minSpan(widthPx, fps);
  const follow = useRef(true);
  const live = useRef({ view, extent, minS, t, playing, masterDuration, frame });
  live.current = { view, extent, minS, t, playing, masterDuration, frame };
  /** Updates `live` at once too, so keys pressed before the next render (auto-repeat) build on each other. */
  const applyView = useCallback((v: View | null) => {
    live.current.view = v ?? live.current.extent;
    setExplicitView(v);
  }, []);
  const applyT = useCallback((x: number) => {
    live.current.t = x;
    setT(x);
  }, []);

  const zoomAround = useCallback((factor: number, anchorT: number) => {
    const k = live.current;
    applyView(zoomAt(k.view, factor, anchorT, k.extent, k.minS));
  }, []);
  const zoomAtPlayhead = useCallback(
    (factor: number) => {
      const k = live.current;
      const anchor = k.t >= k.view.start && k.t <= k.view.end ? k.t : (k.view.start + k.view.end) / 2;
      zoomAround(factor, anchor);
    },
    [zoomAround],
  );
  const pan = useCallback((dt: number) => {
    follow.current = false; // a manual pan stops auto-follow until the next play
    applyView(panBy(live.current.view, dt, live.current.extent));
  }, []);
  const fit = useCallback(() => applyView(null), [applyView]);

  // ---- seeking ----
  const clampT = useCallback((x: number) => Math.min(live.current.masterDuration, Math.max(0, x)), []);
  const seekTo = useCallback(
    (x: number) => {
      const target = clampT(x);
      controller.seek(target);
      applyT(target);
      // a jump (End, an edge, a block) off screen brings the view along
      const next = followView(live.current.view, target, live.current.extent);
      if (next) applyView(next);
    },
    [controller, clampT, applyT, applyView],
  );
  const scrubThrottle = useMemo(() => throttle((x: number) => controller.seekFollowers(x), SCRUB_THROTTLE_MS), [controller]);
  useEffect(() => () => scrubThrottle.cancel(), [scrubThrottle]);
  const resumeAfterScrub = useRef(false);
  const onScrub = useCallback(
    (x: number, phase: "start" | "move" | "end") => {
      const target = clampT(x);
      if (phase === "start") {
        resumeAfterScrub.current = live.current.playing;
        if (live.current.playing) audio.current?.pause();
        seekTo(target);
      } else if (phase === "move") {
        clock.currentTime = target;
        applyT(target);
        scrubThrottle.call(target);
      } else {
        scrubThrottle.cancel();
        seekTo(target);
        if (resumeAfterScrub.current) void audio.current?.play()?.catch(() => {});
        resumeAfterScrub.current = false;
      }
    },
    [clampT, seekTo, clock, scrubThrottle],
  );

  // ---- play / pause; the rAF tick runs only while the master plays ----
  const playBlocked = master === "unset" ? "Set the master audio to play." : master === "offline" ? "Master audio is offline." : null;
  const play = useCallback(() => {
    if (playBlocked || !audio.current) return;
    if (audio.current.currentTime >= live.current.masterDuration - 1e-3) seekTo(0);
    void audio.current.play()?.catch(() => {});
  }, [playBlocked, seekTo]);
  const pause = useCallback(() => audio.current?.pause(), []);
  const toggle = useCallback(() => (live.current.playing ? pause() : play()), [play, pause]);

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    let raf = 0;
    const step = () => {
      controller.tick();
      const now = el.currentTime;
      applyT(now);
      if (follow.current) {
        const k = live.current;
        const next = followView(k.view, now, k.extent);
        if (next) applyView(next);
      }
      raf = requestAnimationFrame(step);
    };
    const onPlay = () => {
      follow.current = true;
      setPlaying(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(step);
    };
    const onPause = () => {
      cancelAnimationFrame(raf);
      setPlaying(false);
      controller.tick(); // pauses the followers
      controller.seekFollowers(el.currentTime); // and lands them on the exact frame
      applyT(el.currentTime);
    };
    const onError = () => setLoadError(true);
    const onLoaded = () => setLoadError(false);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    el.addEventListener("error", onError);
    el.addEventListener("loadedmetadata", onLoaded);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
      el.removeEventListener("error", onError);
      el.removeEventListener("loadedmetadata", onLoaded);
    };
  }, [controller, master]);

  // ---- grid ----
  const [selectedCam, setSelectedCam] = useState<string | null>(null);
  const [maximised, setMaximised] = useState<string | null>(null);
  const toggleMax = useCallback((id: string) => setMaximised((m) => (m === id ? null : id)), []);
  const activeKey = lanes.map((l) => `${l.camera.id}=${activeBlock(l.blocks, t)?.recId ?? ""}`).join("|");
  const active = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const part of activeKey.split("|")) {
      const [cam, rec] = part.split("=");
      if (cam) out[cam] = rec || null;
    }
    return out;
  }, [activeKey]);

  // ---- keys ----
  const edges = useMemo(() => coverageEdges(lanes, masterDuration), [lanes, masterDuration]);
  const keys = useRef({ toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised });
  keys.current = { toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised };
  useEffect(() => {
    let swallowSpaceUp = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (keys.current.maximised && !modalOpen()) setMaximised(null);
        return;
      }
      if (modalOpen() || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = keys.current;
      const now = live.current.t;
      const fr = live.current.frame;
      const act = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      // e.code first for the punctuation keys: their e.key varies with the keyboard layout
      const key = e.code === "Backslash" ? "\\" : e.code === "Equal" ? "=" : e.code === "Minus" ? "-" : e.key;
      switch (key) {
        case " ":
          swallowSpaceUp = true; // a focused button would otherwise activate on keyup
          return act(k.toggle);
        case "ArrowLeft":
          return act(() => k.seekTo(now - (e.shiftKey ? 5 : 1) * fr));
        case "ArrowRight":
          return act(() => k.seekTo(now + (e.shiftKey ? 5 : 1) * fr));
        case "ArrowUp":
        case "ArrowDown": {
          const to = nextEdge(k.edges, now, e.key === "ArrowDown" ? 1 : -1);
          return act(() => to !== null && k.seekTo(to));
        }
        case "Home":
          return act(() => k.seekTo(0));
        case "End":
          return act(() => k.seekTo(live.current.masterDuration));
        case "=":
        case "+":
          return act(() => k.zoomAtPlayhead(ZOOM_STEP));
        case "-":
        case "−":
          return act(() => k.zoomAtPlayhead(1 / ZOOM_STEP));
        case "\\":
          return act(k.fit);
      }
      if (e.shiftKey) return; // ⇧J is the jobs popover
      if (e.code === "KeyK") act(k.pause);
      else if (e.code === "KeyL") act(k.play);
      else if (e.code === "KeyJ") act(() => k.seekTo(now - J_BACK_S));
      else if (e.code === "KeyT")
        act(() => {
          // a zero-width toggle makes the same time re-read
          spokenFlip.current = !spokenFlip.current;
          setSpoken(formatTimecode(now, fps) + (spokenFlip.current ? "\u200b" : ""));
        });
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && swallowSpaceUp) {
        swallowSpaceUp = false;
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [fps]);

  const peaks = useMasterPeaks(project.id, master === "ok", view, masterDuration, widthPx);
  const maxS = extent.end - extent.start;
  const span = view.end - view.start;
  const canZoom = widthPx > 0 && maxS > minS;

  return (
    <div className="tl-screen">
      <h1 className="sr-only">Timeline</h1>
      <span className="sr-only" aria-live="polite" data-testid="tl-live">
        {spoken}
      </span>
      {master === "ok" && <audio ref={audio} src={api.masterUrl(project.id)} preload="auto" />}

      {master === "unset" && (
        <div className="notice stack-gap" role="status">
          <span className="grow">Set the master audio on Import. It's the clock for this timeline.</span>
          <Link to={`/p/${project.id}/import`}>Go to Import</Link>
        </div>
      )}
      {master !== "unset" && attention > 0 && (
        <div className="notice stack-gap" role="status">
          <span className="wi warn" aria-hidden="true">
            ▲
          </span>
          <span className="grow">
            {attention === 1 ? "1 recording needs review." : `${attention} recordings need review.`} Spot-check here or{" "}
            <Link to={`/p/${project.id}/sync`}>Go to sync review</Link>
          </span>
        </div>
      )}

      {lanes.length > 0 && (
        <VideoGrid
          lanes={lanes}
          projectId={project.id}
          active={active}
          outputAspect={outputAspect}
          selectedCam={selectedCam}
          maximised={maximised}
          onSelect={setSelectedCam}
          onToggleMax={toggleMax}
          register={register}
        />
      )}

      <Transport
        playing={playing}
        t={t}
        duration={masterDuration}
        fps={fps}
        blocked={playBlocked}
        loadError={loadError}
        onRetryLoad={() => {
          setLoadError(false);
          audio.current?.load();
        }}
        onToggle={toggle}
        zoomPos={spanToSlider(span, minS, maxS)}
        onZoomPos={(pos) => zoomAtPlayhead(span / sliderToSpan(pos, minS, maxS))}
        onZoomStep={(dir) => zoomAtPlayhead(dir > 0 ? ZOOM_STEP : 1 / ZOOM_STEP)}
        onFit={fit}
        canZoom={canZoom}
      />

      <Timeline
        projectId={project.id}
        lanes={lanes}
        view={view}
        widthPx={widthPx}
        onWidth={setWidthPx}
        t={t}
        fps={fps}
        masterDuration={masterDuration}
        master={master}
        peaks={peaks}
        selectedCam={selectedCam}
        onScrub={onScrub}
        onSeek={seekTo}
        onZoomAt={zoomAround}
        onPan={pan}
      />

      {lanes.length === 0 && (
        <div className="panel panel-body empty stack-gap-top">
          <p>
            Nothing on the timeline yet. <Link to={`/p/${project.id}/import`}>Add footage on Import</Link>.
          </p>
        </div>
      )}
    </div>
  );
}
