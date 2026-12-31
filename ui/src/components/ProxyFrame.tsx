import { Fragment, useEffect, useRef, useState } from "react";
import type { Recording, SphereView, SyncResult } from "../api/types";
import { OriginalPlayer } from "../lib/originalPlayer";
import { PictureFollower, type PictureVideo } from "../lib/pictureFollow";
import { toRecording } from "../lib/syncMap";
import { slateText } from "../lib/syncReview";
import { useSlowLoad } from "../lib/useSlowLoad";
import { ColourCanvas } from "./ColourCanvas";
import { OriginalVideo } from "./OriginalVideo";

interface Props {
  /** null when the recording has no proxy yet. */
  src: string | null;
  /** without a preview: the recording, played from its own files until there is one */
  original?: { projectId: string; recording: Recording } | null;
  /** what its picture still needs to show normal colour (lib/liveColour) */
  cube?: string | null;
  /** 360 footage: where it looks */
  view?: SphereView | null;
  /** Recording time to show. */
  recT: number;
  durationS: number;
  /** One frame, seconds: the seek lands mid-frame so rounding can't show the previous one. */
  frameS: number;
  /** Caption, e.g. "Camera 18:42.300" while lining up by hand. None while you just watch. */
  caption?: string;
  /** Tooltip on the caption, e.g. the SMPTE timecode. */
  captionTitle?: string;
  label: string;
  /** Plays along: the picture runs, muted, on this clock (music time; null while nothing is heard) through `sync`. */
  follow?: { now: () => number | null; latency: () => number; sync: SyncResult } | null;
}

/** The preview at a recording time, paused or following what is played. Dimmed while a seek is in flight; a slate when there is nothing to show. */
export default function ProxyFrame({ src, original = null, cube = null, view = null, recT, durationS, frameS, caption, captionTitle, label, follow }: Props) {
  const video = useRef<(PictureVideo & { pause(): void }) | null>(null);
  /** a new player of the original files: put on its frame like a new preview */
  const [originals, setOriginals] = useState(0);
  const [failed, setFailed] = useState(false);
  const [seeking, setSeeking] = useState(false);
  /** the address whose picture has arrived */
  const [ready, setReady] = useState<string | null>(null);
  /** Bumped by Try again: a fresh element (for a preview a cache-busting query too), so the browser really fetches again. */
  const [attempt, setAttempt] = useState(0);
  const outside = slateText(recT, durationS);
  const following = !!follow && !outside;
  const target = Math.min(durationS, Math.max(0, recT)) + frameS / 2;

  // another preview starts clean, as it is drawn: an effect ran late, and could wipe an error that came first
  const [shown, setShown] = useState(src);
  if (shown !== src) {
    setShown(src);
    setFailed(false);
    setAttempt(0);
  }
  const own = !src && original ? `original:${original.recording.id}` : null;
  const url = own ?? (src && attempt ? `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}` : src);

  const loading = useSlowLoad(!!url && !failed && !outside && ready !== url, url);

  useEffect(() => {
    const v = video.current;
    if (!v || outside || following) return;
    if (Math.abs(v.currentTime - target) > 1e-4) v.currentTime = target;
  }, [target, outside, url, following, originals]);

  // the live values, so a move (a new sync) is picked up on the next frame without restarting the loop
  const live = useRef({ follow, durationS });
  live.current = { follow, durationS };
  useEffect(() => {
    if (!following) return;
    const v = video.current;
    if (!v) return;
    const picture = new PictureFollower(v);
    let was = live.current.follow?.sync;
    let raf = 0;
    const tick = () => {
      const f = live.current.follow;
      const t = f?.now() ?? null;
      if (f && t !== null) {
        if (f.sync !== was) picture.moved();
        was = f.sync;
        // what is heard now, not what was just handed to the speakers
        picture.tick(toRecording(f.sync, t - f.latency()), performance.now() / 1000, live.current.durationS);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (!v.paused) v.pause();
    };
  }, [following, url, originals]);

  let slate: string | null = null;
  if (!url) slate = "No preview yet.";
  else if (failed) slate = own ? "Couldn't play the original file." : "Couldn't load the preview.";
  else if (outside) slate = outside;
  else if (loading) slate = loading === "slow" ? "The preview is taking long to load." : "Loading the preview…";

  return (
    <figure className="proxy-frame">
      <div className={`frame-box${seeking && !following ? " seeking" : ""}`}>
        {src && !failed && (
          <Fragment key={attempt}>
          <video
            ref={(v) => void (video.current = v)}
            src={url ?? undefined}
            muted
            playsInline
            preload="auto"
            aria-label={label}
            hidden={!!outside}
            onLoadedMetadata={(e) => {
              if (!outside) e.currentTarget.currentTime = target;
            }}
            onLoadedData={() => setReady(url)}
            onSeeking={() => setSeeking(true)}
            onSeeked={() => setSeeking(false)}
            onError={() => setFailed(true)}
          />
          <ColourCanvas cube={cube} hidden={!!outside} view={view} />
          </Fragment>
        )}
        {own && original && !failed && (
          <OriginalVideo
            key={attempt}
            projectId={original.projectId}
            recording={original.recording}
            cube={cube}
            label={label}
            hidden={!!outside}
            onPlayer={(p) => {
              if (p) {
                video.current = p;
                setOriginals((n) => n + 1);
              } else if (video.current instanceof OriginalPlayer) video.current = null; // the new preview may be here already
            }}
            onReady={() => setReady(url)}
            onSeeking={() => setSeeking(true)}
            onSeeked={() => setSeeking(false)}
            onError={() => setFailed(true)}
          />
        )}
        {slate && (
          <div className="slate">
            <div className="slate-body">
              <span>{slate}</span>
              {(failed || loading === "slow") && url && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setFailed(false);
                    setAttempt((n) => n + 1);
                  }}
                >
                  Try again
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {caption && (
        <figcaption className="t-caption" title={captionTitle}>
          {caption}
        </figcaption>
      )}
    </figure>
  );
}
