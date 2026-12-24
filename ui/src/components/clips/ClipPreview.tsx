/**
 * Cuts playing without the edit: a clip on its card, cropped to 9:16 as it will be saved, or (`whole`) the full
 * picture with its Motion, for a Look tried on the set. Muted. One <video> per recording, stacked, only the one on
 * air showing; the next cut's is put on its frame early, so a cut is a cut.
 */
import { useEffect, useMemo, useRef } from "react";
import { api } from "../../api/client";
import type { Framing, PeopleSamples, Project, Shot } from "../../api/types";
import { effectFrame } from "../../lib/effects";
import { flashFilter, windowTransform } from "../../lib/useProgramEffects";
import { cropAt, onAir, previewRecordings, previewShots, proxyTime } from "../../lib/clipPreview";

export interface PreviewCuts {
  shots: Shot[];
  framing: Record<string, Framing>;
  /** recording id -> who is where in it, for the cuts that follow the DJ */
  people: Record<string, PeopleSamples | null>;
}

interface Props {
  project: Pick<Project, "id" | "cameras" | "sync" | "settings">;
  clip: { start: number; end: number };
  cuts: PreviewCuts;
  /** the first frame is up: the poster can go */
  onShown: () => void;
  onFail: () => void;
  /** the whole picture, not the upright crop; `motion`: with the cuts' Motion on it */
  whole?: { motion: boolean };
  /** the time to show, when something else keeps it (the music); null: its own clock */
  clock?: () => number | null;
  /** recording id -> a file with just the seconds needed and the recording time it starts at; without it, the whole proxy */
  footage?: Record<string, { src: string; start: number }>;
  /** play once: called at the end instead of starting again */
  onEnd?: () => void;
}

/** a cut's crop path is worked out again this often (s): the window moves slowly */
const CROP_EVERY_S = 0.1;
/** how far a playing picture may drift before it is put back (s) */
const DRIFT_S = 0.25;

export function ClipPreview({ project, clip, cuts, onShown, onFail, whole, clock, footage, onEnd }: Props) {
  const box = useRef<HTMLSpanElement>(null);
  const { start, end } = clip;
  const shots = useMemo(() => previewShots(project, cuts.shots, { start, end }), [project, cuts.shots, start, end]);
  const recs = useMemo(() => previewRecordings(shots), [shots]);
  const live = useRef({ onShown, onFail, clock, onEnd });
  live.current = { onShown, onFail, clock, onEnd };
  const full = !!whole;
  const motion = !!whole?.motion;

  useEffect(() => {
    const root = box.current;
    if (!root) return;
    if (!shots.length) return live.current.onFail();
    const fps = project.settings.fps ? project.settings.fps.num / project.settings.fps.den : 30;
    const video = (rec: string | null) => root.querySelector<HTMLVideoElement>(`video[data-rec="${rec}"]`);
    const fileTime = (shot: Shot, at: number) => proxyTime(project, shot, at) - (footage?.[shot.recording_id!]?.start ?? 0);
    let t = start;
    let current: Shot | null = null;
    let last = performance.now();
    let cropped = -Infinity;
    let shown = false;
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      const on = current ? video(current.recording_id) : null;
      // the clock waits while the picture on air loads, so nothing is skipped
      const kept = live.current.clock?.() ?? null;
      if (kept !== null) t = kept;
      else if (on && on.readyState >= 2 && !on.seeking) t += dt;
      if (t >= end && live.current.onEnd) {
        cancelAnimationFrame(raf);
        return live.current.onEnd();
      }
      const at = onAir(shots, { start, end }, t);
      if (!at) return;
      t = at.t;
      const el = video(at.shot.recording_id);
      if (!el) return;
      const want = fileTime(at.shot, t);
      if (at.shot !== current) {
        const same = current?.recording_id === at.shot.recording_id;
        if (!same && current) video(current.recording_id)?.pause();
        if (Math.abs(el.currentTime - want) > DRIFT_S / 2) el.currentTime = want;
        // a held frame stands still
        if (at.shot.hold == null) void el.play()?.catch(() => {});
        else el.pause();
        for (const v of root.querySelectorAll("video")) v.dataset.on = String(v === el);
        current = at.shot;
        cropped = -Infinity;
        // the next cut's camera waits on its first frame
        const next = shots[shots.indexOf(at.shot) + 1];
        const ahead = next && next.recording_id !== at.shot.recording_id ? video(next.recording_id) : null;
        if (ahead) ahead.currentTime = fileTime(next, Math.max(start, next.start));
      } else if (!el.seeking && Math.abs(el.currentTime - want) > DRIFT_S) el.currentTime = want;
      if (full) {
        const f = motion ? effectFrame(at.shot, t) : { scale: 1 };
        el.style.transform = windowTransform(f.scale, f.x, f.y);
        el.style.filter = flashFilter(f.flash ?? 0);
      } else if (Math.abs(t - cropped) >= CROP_EVERY_S) {
        cropped = t;
        const x = cropAt({ project, shot: at.shot, clip: { start, end }, fps, t, framing: cuts.framing, people: cuts.people[at.shot.recording_id!] ?? null });
        el.style.objectPosition = `${x * 100}% 50%`;
      }
      if (!shown && el.readyState >= 2 && !el.seeking) {
        shown = true;
        live.current.onShown();
      }
    };
    raf = requestAnimationFrame(frame);
    const vids = [...root.querySelectorAll("video")];
    return () => {
      cancelAnimationFrame(raf);
      for (const v of vids) v.pause();
      // stop downloading once the preview has really gone: React's StrictMode runs this once with it still on the page
      queueMicrotask(() => {
        for (const v of vids) {
          if (v.isConnected) continue;
          v.removeAttribute("src");
          v.load();
        }
      });
    };
  }, [project, shots, start, end, cuts, full, motion, footage]);

  return (
    <span ref={box} className={full ? "clip-preview whole" : "clip-preview"} data-testid="clip-preview" aria-hidden="true">
      {recs.map((r) => (
        <video key={r} data-rec={r} data-camera={project.cameras.find((c) => c.recordings.some((x) => x.id === r))?.id} src={footage?.[r]?.src ?? api.proxyUrl(project.id, r)} muted playsInline preload="auto" tabIndex={-1} onError={() => live.current.onFail()} />
      ))}
    </span>
  );
}
