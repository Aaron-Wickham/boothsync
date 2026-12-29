/** How the cameras beside the picture on Color fit their column: every one in sight, or told how many are below. */

/** `full`: picture, name and how it was filmed. `named`: no filmed line. `compact`: the picture alone. `overflow`: it scrolls. */
export type StageTier = "full" | "named" | "compact" | "overflow";

export interface StageFit {
  tier: "compact" | "overflow";
  cols: number;
  /** a tile, px */
  w: number;
  h: number;
  gap: number;
}

/** never smaller than a press can hit: --hit-min */
const MIN_H = 24;
const MAX_COLS = 4;
/** --sp-2, and --sp-1 once three or more stand side by side */
const gapOf = (cols: number) => (cols >= 3 ? 4 : 8);
/** 24.0 can come out as 23.9999 */
const down = (x: number) => Math.floor(x + 1e-6);

/** `n` pictures (16:9) in a `w` × `h` box: the columns that make them largest, fewest first. */
export function stageFit(n: number, w: number, h: number): StageFit {
  let best: StageFit | null = null;
  let densest: StageFit | null = null;
  for (let cols = 1; cols <= MAX_COLS; cols++) {
    const gap = gapOf(cols);
    const rows = Math.max(1, Math.ceil(n / cols));
    const colW = (w - gap * (cols - 1)) / cols;
    const wide = (colW * 9) / 16;
    if (cols === 1 || down(wide) >= MIN_H) densest = { tier: "overflow", cols, w: down(colW), h: MIN_H, gap };
    const room = (h - gap * (rows - 1)) / rows;
    const tall = down(Math.min(wide, room));
    if (tall >= MIN_H && (!best || tall > best.h)) best = { tier: "compact", cols, w: wide <= room ? down(colW) : Math.round((tall * 16) / 9), h: tall, gap };
  }
  return best ?? densest!;
}
