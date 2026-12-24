/** Where the playhead line breaks: round the words it stands on (px, from the tracks' top left). */
export interface TextBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Half the line with its ring, and a pixel of air. */
const REACH_X = 3;
const AIR_Y = 1;

/** The stretches of the line at `x` that would cover a word, top to bottom, overlapping ones joined. */
export function playheadGaps(x: number, boxes: TextBox[]): [top: number, bottom: number][] {
  const hit = boxes
    .filter((b) => x > b.left - REACH_X && x < b.right + REACH_X)
    .map((b): [number, number] => [b.top - AIR_Y, b.bottom + AIR_Y])
    .sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [top, bottom] of hit) {
    const last = out[out.length - 1];
    if (last && top <= last[1]) last[1] = Math.max(last[1], bottom);
    else out.push([top, bottom]);
  }
  return out;
}

/** The gaps as a CSS mask for the line ("" when it is whole). */
export function playheadMask(gaps: [number, number][]): string {
  if (!gaps.length) return "";
  const stops = gaps.flatMap(([a, b]) => [`black ${a.toFixed(1)}px`, `transparent ${a.toFixed(1)}px`, `transparent ${b.toFixed(1)}px`, `black ${b.toFixed(1)}px`]);
  return `linear-gradient(to bottom, ${stops.join(", ")})`;
}
