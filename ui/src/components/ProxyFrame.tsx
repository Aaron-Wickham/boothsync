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
  /** Caption, e.g. "master 0:18:42.300 · 00:18:42;09". */
  caption: string;
  label: string;
}

/** The proxy paused at a recording time. Dimmed while a seek is in flight; a slate when there is nothing to show. */
export default function ProxyFrame({ src, recT, durationS, frameS, caption, label }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const outside = slateText(recT, durationS);
  const target = Math.min(durationS, Math.max(0, recT)) + frameS / 2;

  useEffect(() => setFailed(false), [src]);

  useEffect(() => {
    const v = video.current;
    if (!v || outside) return;
    if (Math.abs(v.currentTime - target) > 1e-4) v.currentTime = target;
  }, [target, outside, src]);

  let slate: string | null = null;
  if (!src) slate = "No proxy yet";
  else if (failed) slate = "Couldn't load the proxy";
  else if (outside) slate = outside;

  return (
    <figure className="proxy-frame">
      <div className={`frame-box${seeking ? " seeking" : ""}`}>
        {src && !failed && (
          <video
            ref={video}
            src={src}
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
        {slate && <div className="slate">{slate}</div>}
      </div>
      <figcaption className="mono muted">{caption}</figcaption>
    </figure>
  );
}
