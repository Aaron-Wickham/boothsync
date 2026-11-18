/**
 * ▶ Play the intro / outro: the engine mixes the room sound and the master with the export's curves
 * (`GET .../export/preview`); this plays that WAV on the audition player and, on every animation
 * frame, reports where it is in master time (`X-Window-Start` + position) and the picture's opacity
 * there, so the screen can move the paused playhead and fade the monitor along with the sound.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { exportPreviewUrl } from "../api/client";
import { createAuditionPlayer, type AuditionPlayer } from "./audition";
import { pictureOpacity, type FadePlan, type FadePreview } from "./exportFades";

/** the engine's longest preview clip, s (media/audio_clip.py MAX_CLIP_S) */
const MAX_CLIP_S = 30;

/** Where the engine starts the clip (api/export.py preview), for an answer without `X-Window-Start`. */
export function windowStart(which: FadePreview, p: FadePlan): number {
  return which === "intro" ? Math.max(p.start, p.musicStart + p.cross + 2 - MAX_CLIP_S) : p.musicEnd - p.cross - 2;
}

export interface FadePreviewOptions {
  projectId: string;
  plan: FadePlan | null;
  /** changes whenever the export settings do: the clip is fetched again rather than replayed from the player's cache */
  version: string;
  /** tests pass a fake; by default the hook owns one */
  player?: AuditionPlayer;
  /** each frame while playing: master time and the picture's opacity there */
  onFrame: (t: number, opacity: number) => void;
  /** after it stops, whatever stopped it */
  onStop: () => void;
  /** the clip couldn't load or play */
  onError: (which: FadePreview) => void;
}

export interface FadePreviewHook {
  playing: FadePreview | null;
  /** a second click on the one playing stops it; the other one switches */
  toggle: (which: FadePreview) => void;
  stop: () => void;
}

export function useFadePreview(o: FadePreviewOptions): FadePreviewHook {
  const own = useMemo(() => (o.player ? null : createAuditionPlayer()), [o.player]);
  const player = (o.player ?? own) as AuditionPlayer;
  useEffect(() => () => own?.dispose(), [own]);

  const live = useRef(o);
  live.current = o;
  const [playing, setPlaying] = useState<FadePreview | null>(null);
  const now = useRef<FadePreview | null>(null);
  const raf = useRef(0);
  const gen = useRef(0);

  const halt = useCallback(() => {
    gen.current++;
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    player.stop();
    const was = now.current;
    now.current = null;
    setPlaying(null);
    return was;
  }, [player]);

  const stop = useCallback(() => {
    if (halt()) live.current.onStop();
  }, [halt]);

  const start = useCallback(
    (which: FadePreview) => {
      halt();
      const plan = live.current.plan;
      if (!plan) return;
      player.prime(); // inside the click: the audio context may only start in a user gesture
      const mine = gen.current;
      now.current = which;
      setPlaying(which);
      const { projectId, version } = live.current;
      const url = `${exportPreviewUrl(projectId, which)}&v=${encodeURIComponent(version)}`;
      player.onEnded(() => {
        if (mine === gen.current) stop();
      });
      player.start({ masterUrl: url, cameraUrl: null, loop: false }).then(
        () => {
          if (mine !== gen.current) return;
          const head = Number.parseFloat(player.header("X-Window-Start") ?? "");
          const w0 = Number.isFinite(head) ? head : windowStart(which, plan);
          const frame = () => {
            if (mine !== gen.current) return;
            const pos = player.position();
            if (pos === null) return stop();
            const t = w0 + pos;
            live.current.onFrame(t, pictureOpacity(t, plan));
            raf.current = requestAnimationFrame(frame);
          };
          raf.current = requestAnimationFrame(frame);
        },
        () => {
          if (mine !== gen.current) return;
          halt();
          live.current.onError(which);
        },
      );
    },
    [halt, player, stop],
  );

  const toggle = useCallback((which: FadePreview) => (now.current === which ? stop() : start(which)), [start, stop]);

  useEffect(
    () => () => {
      gen.current++;
      cancelAnimationFrame(raf.current);
      player.stop();
    },
    [player],
  );

  return useMemo(() => ({ playing, toggle, stop }), [playing, toggle, stop]);
}
