import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { playsOriginal } from "./originalPlayer";
import { api } from "../api/client";
import type { Project, Recording, SyncResult } from "../api/types";
import { createAuditionPlayer, type AuditionSpec } from "./audition";
import { auditionRanges } from "./syncReview";
import { soundKey } from "./roomSound";
import { CHECK_S } from "./useSyncView";
import { REFETCH_MS } from "./useSyncTraces";
import type { SyncView } from "./useSyncView";

interface Inputs {
  project: Project;
  rec: Recording;
  sync: SyncResult | undefined;
  hasResult: boolean;
  masterAvailable: boolean;
  /** the screen is put away: nothing plays */
  away: boolean;
  view: SyncView;
}

/** Sync check: hearing the spot, the music and the camera on one clock, with the playhead over the waveform. */
export type SyncAudition = ReturnType<typeof useSyncAudition>;

export function useSyncAudition({ project, rec, sync, hasResult, masterAvailable, away, view }: Inputs) {
  const { camT, checksByEar, isRoom, lineUpShown, masterT, toolsOpen, wavesShown, win, zoom } = view;
  // ---- audition: two engine-cut clips on one clock ----------------------------
  const player = useMemo(() => createAuditionPlayer(), []);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  // the playhead moves every frame: written straight to its element, never through state (no render per frame)
  const playheadEl = useRef<HTMLSpanElement>(null);
  const [auditionError, setAuditionError] = useState<string | null>(null);
  /** no preview yet, but its own files play */
  const original = !isRoom && !rec.proxy_path && playsOriginal(rec);
  const camClip = hasResult && (!!rec.proxy_path || original);
  // checking: the music alone in both ears, and the picture plays with it. More tools: music left, camera right.
  // lining up by hand: the music alone, so you hear the moment, not the old fit
  const checking = !wavesShown;
  const ranges = auditionRanges(camClip && sync && (toolsOpen || checksByEar) ? sync : null, masterT, checking ? CHECK_S : zoom);
  // lining up a room sound: either side can be heard on its own, to find the moment in both
  const [hearRoom, setHearRoom] = useState(false);
  const roomAlone = isRoom && lineUpShown && hearRoom;
  const spec: AuditionSpec = {
    masterUrl: roomAlone ? api.audioUrl(project.id, rec.id, camT, Math.min(rec.duration_s, camT + zoom)) : masterAvailable ? api.audioUrl(project.id, "master", ranges.master.start, ranges.master.end) : null,
    cameraUrl: ranges.camera ? api.audioUrl(project.id, rec.id, ranges.camera.start, ranges.camera.end) : null,
    loop: checking || loop,
    mix: isRoom,
    version: `${project.master_audio?.path ?? ""}|${soundKey(rec)}`,
  };
  const specKey = `${spec.version}|${spec.masterUrl}|${spec.cameraUrl}|${spec.loop}`;
  const specRef = useRef(spec);
  specRef.current = spec;
  const [settledKey, setSettledKey] = useState(specKey);
  useEffect(() => {
    const t = setTimeout(() => setSettledKey(specKey), REFETCH_MS);
    return () => clearTimeout(t);
  }, [specKey]);
  // nothing to check a picture against until there is one, and a sync to check
  const canAudition = !!spec.masterUrl && (!checking || camClip);
  const auditionReason = !project.master_audio ? "No music yet" : project.master_offline ? "The music is offline" : checking && !rec.proxy_path && !original ? "No preview yet" : null;
  const clipLen = ranges.master.end - ranges.master.start;

  const specLen = useRef(clipLen);
  specLen.current = clipLen;

  useEffect(() => () => player.dispose(), [player]);
  useEffect(() => {
    player.onEnded(() => {
      setPlaying(false);
      showPlayhead.current(null);
    });
  }, [player]);

  useEffect(() => {
    if (away) setPlaying(false);
  }, [away]);

  /** Bumped to start the clip again from its beginning (after a move, so what changed is seen at once). */
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let live = true;
    player.start(specRef.current).catch(() => {
      if (!live) return;
      setPlaying(false);
      setAuditionError(`Couldn't play this. Check that the music and this ${isRoom ? "recorder" : "camera"}'s drive are connected.`);
    });
    let raf = 0;
    const tick = () => {
      const p = roomAloneRef.current ? null : player.position();
      showPlayhead.current(p === null ? null : p / Math.max(1e-6, specLen.current));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      live = false;
      cancelAnimationFrame(raf);
      player.stop();
      showPlayhead.current(null);
    };
  }, [playing, settledKey, again, player, isRoom]);
  // The playhead runs across the audition clip; map it onto the drawn window when they differ (zoomed in).
  const showPlayhead = useRef<(clipFrac: number | null) => void>(() => {});
  showPlayhead.current = (clipFrac) => {
    const el = playheadEl.current;
    if (!el) return;
    const frac = clipFrac === null ? null : (ranges.master.start + clipFrac * clipLen - win.start) / (win.end - win.start);
    const on = frac !== null && frac >= 0 && frac <= 1;
    el.hidden = !on;
    if (on) el.style.left = `${frac * 100}%`;
  };

  const roomAloneRef = useRef(roomAlone);
  roomAloneRef.current = roomAlone;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const toggleAudition = useCallback(() => {
    if (!canAudition) return;
    // Create/resume the AudioContext here, inside the click or keydown: WebKit leaves a context
    // created later (after the clips load) suspended.
    if (!playingRef.current) player.prime();
    setAuditionError(null);
    setPlaying((p) => !p);
  }, [canAudition, player]);
  /** Lining up by ear: play the room's side or the music's; the one that is playing stops. */
  const hearSide = (room: boolean) => {
    const same = hearRoom === room;
    setHearRoom(room);
    setAuditionError(null);
    if (playing && same) return setPlaying(false);
    player.prime();
    setPlaying(true);
  };
  /** From the clip's start, now: after a move or at another spot. */
  const playAgain = useCallback(() => {
    if (!canAudition) return;
    player.prime();
    setAuditionError(null);
    setPlaying(true);
    setAgain((n) => n + 1);
  }, [canAudition, player]);

  return {
    player, playing, playingRef, loop, setLoop, playheadEl, auditionError, auditionReason, original, ranges, clipLen, canAudition,
    hearRoom, roomAlone, hearSide, toggleAudition, playAgain, setAgain,
  };
}
