import { useEffect, useRef, useState } from "react";
import { formatOffset } from "../lib/timecode";

interface Props {
  /** null when the recording has no proxy yet. */
  src: string | null;
  /** Recording time to show. */
  recT: number;
  durationS: number;
  /** Caption, e.g. "master 0:18:42.300". */
  caption: string;
  label: string;
}

/** The proxy paused at a recording time. A slate stands in when there is nothing to show. */
export default function ProxyFrame({ src, recT, durationS, caption, label }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const outside = recT < 0 || recT > durationS;

  useEffect(() => setFailed(false), [src]);

  useEffect(() => {
    const v = video.current;
    if (!v || outside) return;
    const t = Math.max(0, recT);
    if (Math.abs(v.currentTime - t) > 1e-3) v.currentTime = t;
  }, [recT, outside, src]);

  let slate: string | null = null;
  if (!src) slate = "No proxy yet";
  else if (failed) slate = "Couldn't load the proxy";
  else if (outside) slate = `Camera isn't recording here (${formatOffset(recT)} in the recording)`;

  return (
    <figure className="proxy-frame">
      <div className="frame-box">
        {src && !failed && (
          <video
            ref={video}
            src={src}
            muted
            playsInline
            preload="auto"
            aria-label={label}
            hidden={outside}
            onLoadedMetadata={(e) => {
              if (!outside) e.currentTarget.currentTime = Math.max(0, recT);
            }}
            onError={() => setFailed(true)}
          />
        )}
        {slate && <div className="slate">{slate}</div>}
      </div>
      <figcaption className="mono muted">{caption}</figcaption>
    </figure>
  );
}
