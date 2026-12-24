/**
 * A preset's picture on its tile: a small booth with the zoom drawn over it, beat by beat, the drop in the middle.
 * It stands still until the pointer or the keyboard is on the tile, then plays the preset once over; not at all when
 * the Mac asks for less motion.
 */
import { memo, useEffect, useMemo, useRef } from "react";
import { BEATS, DROP_BEAT, motionFrames, motionPath } from "../../lib/motionTile";
import type { MotionNumbers } from "../../lib/motionNumbers";

const W = 128;
const H = 48;
/** 16 beats at about 130 a minute: a strobe then flashes about twice a second */
const PLAY_MS = 7400;

const calm = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const MotionArt = memo(function MotionArt({ numbers, on }: { numbers: MotionNumbers; on: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const scene = useRef<SVGGElement>(null);
  const white = useRef<SVGRectElement>(null);
  const head = useRef<SVGLineElement>(null);
  const frames = useMemo(() => motionFrames(numbers, on), [numbers, on]);
  const line = useMemo(() => motionPath(frames, W, H - 8), [frames]);

  useEffect(() => {
    const tile = svg.current?.closest(".ui-tile");
    if (!tile || !on) return;
    let playing: Animation[] = [];
    const stop = () => {
      for (const a of playing) a.cancel();
      playing = [];
    };
    const play = () => {
      stop();
      if (calm() || typeof scene.current?.animate !== "function") return;
      const opts = { duration: PLAY_MS, iterations: Infinity };
      playing = [
        scene.current.animate(frames.map((f) => ({ transform: `translate(${(f.x * W).toFixed(2)}px, ${(f.y * H).toFixed(2)}px) scale(${f.scale.toFixed(4)})` })), opts),
        white.current!.animate(frames.map((f) => ({ opacity: f.flash })), opts),
        head.current!.animate([{ transform: "translateX(0)", opacity: 1 }, { transform: `translateX(${W}px)`, opacity: 1 }], opts),
      ];
    };
    const focus = () => tile.matches(":focus-visible") && play();
    tile.addEventListener("pointerenter", play);
    tile.addEventListener("pointerleave", stop);
    tile.addEventListener("focus", focus);
    tile.addEventListener("blur", stop);
    return () => {
      stop();
      tile.removeEventListener("pointerenter", play);
      tile.removeEventListener("pointerleave", stop);
      tile.removeEventListener("focus", focus);
      tile.removeEventListener("blur", stop);
    };
  }, [frames, on]);

  const beatW = W / BEATS;
  const flashes = on ? Array.from({ length: BEATS - DROP_BEAT }, (_, i) => frames[Math.round(((DROP_BEAT + i) / BEATS) * (frames.length - 1))].flash) : [];
  return (
    <svg ref={svg} className="motion-art" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g ref={scene} className="motion-art-scene">
        <circle cx="64" cy="17" r="5" />
        <path d="M54 34v-4a8 8 0 0 1 8-7h4a8 8 0 0 1 8 7v4z" />
        <rect x="38" y="33" width="52" height="15" rx="2" />
        <rect x="16" y="20" width="12" height="28" rx="2" />
        <rect x="100" y="20" width="12" height="28" rx="2" />
      </g>
      {/* where it flashes, as light on the timeline */}
      {flashes.map((f, i) => f > 0 && <rect key={i} className="motion-art-light" x={(DROP_BEAT + i) * beatW} y="0" width={beatW / 2} height={H} opacity={f * 0.7} />)}
      <line className="motion-art-drop" x1={DROP_BEAT * beatW} x2={DROP_BEAT * beatW} y1="0" y2={H} />
      <g transform="translate(0 4)">
        {on && numbers.split_pct > 0 && <path className="motion-art-line split" d={line} transform="translate(2.5 0)" />}
        <path className="motion-art-line" d={line} />
      </g>
      <line ref={head} className="motion-art-head" x1="0" x2="0" y1="0" y2={H} />
      <rect ref={white} className="motion-art-flash" width={W} height={H} />
    </svg>
  );
});
