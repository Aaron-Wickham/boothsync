import { useEffect, useRef, useState } from "react";
import { slateText } from "../lib/syncReview";

interface Props {
  /** null when the recording has no proxy yet. */
  src: string | null;
  /** Recording time to show. */
  recT: number;
  durationS: number;
  /** One frame, seconds: the seek lands mid-frame so rounding can't show the previous one. */
  frameS: number;
  /** Caption, e.g. "Master 0:18:42.3" (or "camera 0:18:42.300 · 00:18:42;09" while lining up by hand). */
  caption: string;
  /** Tooltip on the caption, e.g. the SMPTE timecode. */
  captionTitle?: string;
  label: string;
}

/** The proxy paused at a recording time. Dimmed while a seek is in flight; a slate when there is nothing to show. */
export default function ProxyFrame({ src, recT, durationS, frameS, caption, captionTitle, label }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [seeking, setSeeking] = useState(false);
  /** Bumped by Try again: a fresh element and a cache-busting query, so the browser really fetches again. */
  const [attempt, setAttempt] = useState(0);
  const outside = slateText(recT, durationS);
  const target = Math.min(durationS, Math.max(0, recT)) + frameS / 2;

  useEffect(() => {
    setFailed(false);
    setAttempt(0);
  }, [src]);
  const url = src && attempt ? `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}` : src;

  useEffect(() => {
    const v = video.current;
    if (!v || outside) return;
    if (Math.abs(v.currentTime - target) > 1e-4) v.currentTime = target;
  }, [target, outside, url]);

  let slate: string | null = null;
  if (!src) slate = "No preview yet.";
  else if (failed) slate = "Couldn't load the preview.";
  else if (outside) slate = outside;

  return (
    <figure className="proxy-frame">
      <div className={`frame-box${seeking ? " seeking" : ""}`}>
        {src && !failed && (
          <video
            key={attempt}
            ref={video}
            src={url ?? undefined}
            muted
            playsInline
            preload="auto"
            aria-label={label}
            hidden={!!outside}
            onLoadedMetadata={(e) => {
              if (!outside) e.currentTarget.currentTime = target;
            }}
            onSeeking={() => setSeeking(true)}
            onSeeked={() => setSeeking(false)}
            onError={() => setFailed(true)}
          />
        )}
        {slate && (
          <div className="slate">
            <div className="slate-body">
              <span>{slate}</span>
              {failed && src && (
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
      <figcaption className="mono muted" title={captionTitle}>
        {caption}
      </figcaption>
    </figure>
  );
}
