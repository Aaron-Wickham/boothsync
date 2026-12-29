import { useEffect, useRef, useState } from "react";

/** ms before each new try of a drop's frame that failed to load */
export const FRAME_RETRY_MS = [1500, 4000, 10000];

/** A small frame of the set at the drop (a beat in: the room moving), from the camera the edit shows there. */
export function DropFrame({ projectId, t }: { projectId: string; t: number }) {
  // a frame that fails once (the engine busy, a proxy not ready) is asked for again, a few times, further apart
  const [tries, setTries] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    setTries(0);
    setLoaded(false);
    setWaiting(false);
    return () => window.clearTimeout(timer.current);
  }, [projectId, t]);
  const failed = () => {
    if (tries >= FRAME_RETRY_MS.length) return setWaiting(true); // out of tries: the plain slate
    setWaiting(true);
    timer.current = window.setTimeout(() => {
      setWaiting(false);
      setTries((n) => n + 1);
    }, FRAME_RETRY_MS[tries]);
  };
  const givenUp = waiting && tries >= FRAME_RETRY_MS.length;
  return (
    <span className={`drop-frame${!givenUp && !loaded ? " pic-loading" : ""}`} aria-hidden="true">
      {!waiting && (
        <img
          key={tries}
          src={`/api/projects/${projectId}/frame?t=${(t + 0.5).toFixed(2)}${tries ? `&try=${tries}` : ""}`}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={failed}
        />
      )}
    </span>
  );
}
