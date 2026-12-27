/** A recording played from its own files until its preview is made (lib/originalPlayer): two players, one showing. */
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { Recording } from "../api/types";
import type { ColourSpan } from "../lib/liveColour";
import { chaptersOf, OriginalPlayer } from "../lib/originalPlayer";
import { ColourCanvas } from "./ColourCanvas";

export interface OriginalEvents {
  onPlayer: (p: OriginalPlayer | null) => void;
  onReady?: () => void;
  onWaiting?: () => void;
  onPlaying?: () => void;
  onSeeking?: () => void;
  onSeeked?: () => void;
  onError?: () => void;
}

const SIDES = [0, 1] as const;

export function OriginalVideo({ projectId, recording, cube, spans, before, camera, label, hidden = false, ...on }: OriginalEvents & {
  projectId: string;
  recording: Recording;
  /** what the files need to show normal colour (lib/liveColour) */
  cube: string | null;
  spans?: ColourSpan[];
  /** on the Colour step: as filmed */
  before?: string | null;
  camera?: string;
  label: string;
  hidden?: boolean;
}) {
  const a = useRef<HTMLVideoElement>(null);
  const b = useRef<HTMLVideoElement>(null);
  const player = useRef<OriginalPlayer | null>(null);
  const [shown, setShown] = useState<0 | 1>(0);
  const live = useRef(on);
  live.current = on;
  // by value: the project is read again on every change
  const key = JSON.stringify(chaptersOf(recording, (n) => api.originalUrl(projectId, recording.id, n)));
  const chapters = useMemo(() => JSON.parse(key) as ReturnType<typeof chaptersOf>, [key]);

  useEffect(() => {
    const els = [a.current, b.current];
    if (!els[0] || !els[1]) return;
    const p = new OriginalPlayer(chapters, [els[0], els[1]], setShown);
    player.current = p;
    setShown(0);
    live.current.onPlayer(p);
    return () => {
      live.current.onPlayer(null);
      player.current = null;
      for (const v of els) {
        // stop reading the file: these are the big ones
        v?.pause();
        v?.removeAttribute("src");
        v?.load();
      }
    };
  }, [chapters]);

  return SIDES.map((i) => {
    const mine = (fn?: () => void) => () => player.current && i === shown && fn?.();
    return [
      <video
        key={`v${i}`}
        ref={i === 0 ? a : b}
        data-camera={camera}
        data-original=""
        muted
        playsInline
        preload="auto"
        aria-label={i === shown ? label : undefined}
        aria-hidden={i !== shown}
        // seen or not, never hidden: the next chapter has to find its first frame
        style={i === shown ? undefined : UNSEEN}
        hidden={hidden}
        onLoadedMetadata={() => player.current?.metadata(i)}
        onTimeUpdate={() => player.current?.moved(i)}
        onEnded={() => player.current?.ended(i)}
        onLoadedData={mine(() => live.current.onReady?.())}
        onCanPlay={mine(() => live.current.onReady?.())}
        onWaiting={mine(() => live.current.onWaiting?.())}
        onPlaying={mine(() => live.current.onPlaying?.())}
        onSeeking={mine(() => live.current.onSeeking?.())}
        onSeeked={mine(() => live.current.onSeeked?.())}
        onError={mine(() => live.current.onError?.())}
      />,
      <ColourCanvas key={`c${i}`} cube={cube} spans={spans} of="original" before={before} draft={before ? `${recording.id}:original` : undefined} camera={camera} hidden={hidden || i !== shown} />,
    ];
  });
}
const UNSEEN = { visibility: "hidden" } as const;
