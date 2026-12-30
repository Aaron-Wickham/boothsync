/**
 * A Look tried on the picture: about 8 seconds around the nearest drop, cut as that Look would cut them, over the
 * program and labelled. The engine works the cuts out without saving; they are played by the clip cards' player, so
 * the edit, the playhead and undo are never touched, and when it goes the real picture is there underneath.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project, Shot } from "../../api/types";
import { lookPreview, useLookPreview, type LookAsk } from "../../lib/lookPreview";
import { api } from "../../api/client";
import { usePlayKey } from "../../lib/playKey";
import { lookFootage, type LookFootage } from "../../lib/lookFootage";
import { previewSpan } from "../../lib/looks";
import type { PlayheadStore } from "../../lib/playhead";
import { ClipPreview, type PreviewCuts } from "../clips/ClipPreview";

/** the music has this long to start before the picture goes on without it */
const MUSIC_WAIT_MS = 1500;

interface Props {
  project: Pick<Project, "id" | "cameras" | "sync" | "settings">;
  /** the edit on screen: when it changes under a preview, the preview goes */
  shots: Shot[];
  drops: { t: number }[];
  playhead: PlayheadStore;
  /** the set's length, s */
  end: number;
  /** the set is playing */
  playing: boolean;
  onPause: () => void;
  /** the music can be read */
  music: boolean;
  /** effects are on in the preview */
  motion: boolean;
}

export function LookPreview({ project, shots, drops, playhead, end, playing, onPause, music, motion }: Props) {
  const { ask } = useLookPreview();
  const live = useRef({ project, drops, playhead, end, playing, onPause });
  live.current = { project, drops, playhead, end, playing, onPause };
  const [got, setGot] = useState<{ ask: LookAsk; span: { start: number; end: number }; footage: LookFootage; cuts: PreviewCuts } | null>(null);

  useEffect(() => lookPreview.stage(() => live.current.playing), []);
  // the set starts, or its cuts change: that is what the picture shows
  useEffect(() => {
    if (playing) lookPreview.stop();
  }, [playing]);
  const first = useRef(shots);
  useEffect(() => {
    if (first.current !== shots) lookPreview.stop();
    first.current = shots;
  }, [shots]);

  const id = project.id;
  useEffect(() => {
    if (!ask) return;
    if (ask.pressed) live.current.onPause();
    const l = live.current;
    const span = previewSpan(l.drops, l.playhead.get(), l.end);
    let on = true;
    lookFootage(l.project, span, ask.settings).then(
      (footage) => on && setGot({ ask, span, footage, cuts: { shots: footage.shots, framing: {}, people: {} } }),
      () => on && lookPreview.fail(ask),
    );
    // Esc gives the picture back, and does nothing else
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      lookPreview.stop();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      on = false;
      window.removeEventListener("keydown", key, true);
      setGot(null);
    };
  }, [ask, id]);

  if (!ask || got?.ask !== ask) return null;
  return <Playing key={`${ask.id} ${ask.pressed}`} project={project} ask={ask} span={got.span} cuts={got.cuts} footage={got.footage} music={music && ask.pressed} motion={motion} />;
}

function Playing({ project, ask, span, cuts, footage, music, motion }: Pick<Props, "project" | "music" | "motion"> & { ask: LookAsk; span: { start: number; end: number }; cuts: PreviewCuts; footage: LookFootage }) {
  const [shown, setShown] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  usePlayKey(ask.pressed ? () => lookPreview.stop(ask.id) : null);
  /** the music keeps the time while it plays; the picture waits on its first frame until it does */
  const sound = useRef<"waiting" | "on" | "off">(music ? "waiting" : "off");
  const whole = useMemo(() => ({ motion }), [motion]);
  useEffect(() => {
    const el = audio.current;
    return () => el?.pause();
  }, []);
  const begin = () => {
    setShown(true);
    const el = audio.current;
    if (!el || sound.current !== "waiting") return;
    const off = () => void (sound.current === "waiting" && (sound.current = "off"));
    setTimeout(off, MUSIC_WAIT_MS);
    el.play().then(() => void (sound.current === "waiting" ? (sound.current = "on") : el.pause()), off);
  };
  const clock = () => {
    if (sound.current === "waiting") return span.start;
    return sound.current === "on" ? span.start + (audio.current?.currentTime ?? 0) : null;
  };
  return (
    <div className={shown ? "look-preview shown" : "look-preview"} data-testid="look-preview">
      <ClipPreview project={project} clip={span} cuts={cuts} whole={whole} clock={clock} footage={footage.pictures} onShown={begin} onFail={() => lookPreview.fail(ask)} onEnd={ask.pressed ? () => lookPreview.stop(ask.id) : undefined} />
      {music && <audio ref={audio} src={api.audioUrl(project.id, "master", span.start, span.end)} preload="auto" onError={() => (sound.current = "off")} onEnded={() => lookPreview.stop(ask.id)} />}
      <div className="tile-cap" role="status">
        <span className="tile-cap-name">{`Previewing ${ask.name}`}</span>
      </div>
    </div>
  );
}
