/** What the picture is made of, read from the graded picture itself: brightness, red green and blue, colour, and how much of each level. */
import { useEffect, useRef, useState } from "react";
import { drawVector, drawWave, EDGE, histogram, SKIN, vectorAt, type Scope } from "../../lib/scopes";
import { readStored, writeNow } from "../../lib/storage";
import { Segmented } from "../../ui/Segmented";

const KEY = "boothsync:scope";
const SCOPES: { value: Scope; label: string; title: string }[] = [
  { value: "wave", label: "Wave", title: "Brightness across the picture" },
  { value: "rgb", label: "RGB", title: "Red, green and blue across the picture" },
  { value: "vector", label: "Vector", title: "Colour: its shade and how strong. Skin of every tone lies along the line." },
];
/** the copy of the picture they read */
const PW = 240;
const W = 232;
const H = 150;
const BINS = 58;
const BARS = 100;
/** 15 a second; slowed when reading takes too long, or while the page misses frames, so playing is never what waits */
const EVERY_MS = 1000 / 15;
const COSTLY_MS = 8;
const LATE_MS = 40;
const REST_MS = 1000;

type Picture = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement;
const sizeOf = (p: Picture) => (p instanceof HTMLVideoElement ? [p.videoWidth, p.videoHeight] : p instanceof HTMLImageElement ? [p.naturalWidth, p.naturalHeight] : [p.width, p.height]);

function lines(c: CanvasRenderingContext2D, scope: Scope, line: string, skin: string) {
  c.lineWidth = 1;
  c.strokeStyle = line;
  c.beginPath();
  if (scope !== "vector") {
    for (let i = 0; i < 5; i++) {
      const y = Math.round(EDGE + (i * (H - 1 - 2 * EDGE)) / 4) + 0.5;
      c.moveTo(0, y);
      c.lineTo(W, y);
    }
    c.stroke();
    return;
  }
  const r = (Math.min(W, H) * 0.92) / 2;
  c.arc(W / 2, H / 2, r, 0, 7);
  c.stroke();
  c.strokeStyle = skin;
  c.beginPath();
  c.moveTo(W / 2, H / 2);
  c.lineTo(W / 2 + SKIN[0] * r, H / 2 - SKIN[1] * r);
  c.stroke();
  for (const [x, y] of [[191, 0, 0], [0, 191, 0], [0, 0, 191], [191, 191, 0], [0, 191, 191], [191, 0, 191]].map(([a, b, d]) => vectorAt(a, b, d, W, H))) c.strokeRect(Math.round(x) - 2.5, Math.round(y) - 2.5, 5, 5);
}

/** `picture`: the picture on screen now, as graded; null when there is none. */
export function Scopes({ picture }: { picture: () => Picture | null }) {
  const [scope, setScope] = useState<Scope>(() => SCOPES.find((s) => s.value === readStored(KEY))?.value ?? "wave");
  const main = useRef<HTMLCanvasElement>(null);
  const bars = useRef<HTMLCanvasElement>(null);
  const live = useRef(picture);
  live.current = picture;
  useEffect(() => {
    const top = main.current?.getContext("2d");
    const low = bars.current?.getContext("2d");
    const small = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!top || !low || !small) return;
    const css = getComputedStyle(main.current!);
    const [line, skin, ...channels] = ["--border-strong", "--text-muted", "--ch-red", "--ch-green", "--ch-blue"].map((n) => css.getPropertyValue(n));
    let raf = 0;
    let last = 0;
    let frame = 0;
    let rest = 0;
    let every = EVERY_MS;
    const read = () => {
      const p = live.current();
      const [w, h] = p ? sizeOf(p) : [0, 0];
      top.clearRect(0, 0, W, H);
      low.clearRect(0, 0, W, BARS);
      if (p && w && h) {
        const ph = Math.max(1, Math.round((PW * h) / w));
        if (small.canvas.width !== PW || small.canvas.height !== ph) Object.assign(small.canvas, { width: PW, height: ph });
        small.drawImage(p, 0, 0, PW, ph);
        const px = small.getImageData(0, 0, PW, ph).data;
        const out = top.createImageData(W, H);
        if (scope === "vector") drawVector(px, PW, ph, out.data, W, H);
        else drawWave(px, PW, ph, out.data, W, H, scope === "rgb");
        top.putImageData(out, 0, 0);
        low.globalCompositeOperation = "lighter";
        histogram(px, BINS).forEach((v, c) => {
          low.fillStyle = channels[c];
          v.forEach((n, i) => low.fillRect((i * W) / BINS, BARS - n * (BARS - 4), W / BINS, n * (BARS - 4)));
        });
        low.globalCompositeOperation = "source-over";
      }
      lines(top, scope, line, skin);
    };
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (frame && now - frame > LATE_MS) rest = now + REST_MS;
      frame = now;
      if (now < rest || now - last < every) return;
      last = now;
      const t = performance.now();
      try {
        read();
      } catch {
        // a picture the page may not read: the scopes stay as they were
      }
      every = performance.now() - t > COSTLY_MS ? Math.min(1000, every * 1.5) : Math.max(EVERY_MS, every * 0.9);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [scope]);
  return (
    <div className="scopes">
      <Segmented
        label="Scope"
        size="sm"
        options={SCOPES}
        value={scope}
        onChange={(v) => {
          setScope(v);
          writeNow(KEY, v);
        }}
      />
      <canvas ref={main} width={W} height={H} role="img" aria-label={SCOPES.find((s) => s.value === scope)!.title} />
      <canvas ref={bars} width={W} height={BARS} role="img" aria-label="How much of the picture is at each level" />
    </div>
  );
}
