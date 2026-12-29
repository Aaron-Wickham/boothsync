/** What the Colour step's scopes show of a picture (RGBA bytes, a small copy of it). Each fills an RGBA image of its own size. */
export type Scope = "wave" | "rgb" | "vector";

const LUMA = [0.2126, 0.7152, 0.0722];
/** room above white and under black, so both show as lines */
export const EDGE = 6;

const add = (out: Uint8ClampedArray, w: number, x: number, y: number, r: number, g: number, b: number) => {
  const i = (Math.round(y) * w + Math.round(x)) * 4;
  out[i] += r;
  out[i + 1] += g;
  out[i + 2] += b;
  out[i + 3] = 255;
};

/** How bright one dot is, so a scope looks the same whatever the picture's size. */
const dot = (pixels: number, w: number) => Math.max(8, Math.min(120, (42 * 130 * w) / Math.max(1, pixels)));

/** Brightness across the picture, or red, green and blue side by side. */
export function drawWave(px: Uint8ClampedArray, pw: number, ph: number, out: Uint8ClampedArray, w: number, h: number, parade: boolean) {
  const y = (v: number) => h - 1 - EDGE - (v / 255) * (h - 1 - 2 * EDGE);
  const k = dot(pw * ph, w) * (parade ? 1.4 : 1);
  const third = Math.floor((w - 12) / 3);
  for (let i = 0, n = 0; i < px.length; i += 4, n++) {
    const x = (n % pw) / Math.max(1, pw - 1);
    if (!parade) {
      const l = LUMA[0] * px[i] + LUMA[1] * px[i + 1] + LUMA[2] * px[i + 2];
      add(out, w, x * (w - 1), y(l), k, k, k);
    } else {
      add(out, w, x * (third - 1), y(px[i]), k, k * 0.25, k * 0.25);
      add(out, w, third + 6 + x * (third - 1), y(px[i + 1]), k * 0.25, k, k * 0.35);
      add(out, w, 2 * (third + 6) + x * (third - 1), y(px[i + 2]), k * 0.35, k * 0.5, k);
    }
  }
}

/** Rec.709's Cb and Cr of a colour (0 to 255), -0.5 to 0.5. */
export function chroma(r: number, g: number, b: number): [number, number] {
  const l = LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
  return [(b - l) / 1.8556 / 255, (r - l) / 1.5748 / 255];
}

/** Colour: which way is its hue, how far is its strength. Red is up, blue right, as on every vectorscope. */
export function vectorAt(r: number, g: number, b: number, w: number, h: number): [number, number] {
  const [cb, cr] = chroma(r, g, b);
  const k = Math.min(w, h) * 0.92;
  return [w / 2 + cb * k, h / 2 - cr * k];
}

export function drawVector(px: Uint8ClampedArray, pw: number, ph: number, out: Uint8ClampedArray, w: number, h: number) {
  const k = dot(pw * ph, w) / 42;
  for (let i = 0; i < px.length; i += 4) {
    const [x, y] = vectorAt(px[i], px[i + 1], px[i + 2], w, h);
    add(out, w, Math.min(w - 1, Math.max(0, x)), Math.min(h - 1, Math.max(0, y)), k * (14 + px[i] / 6), k * (14 + px[i + 1] / 6), k * (14 + px[i + 2] / 6));
  }
}

/** The way skin of every tone lies on a vectorscope: a unit step from the middle (right, up). */
export const SKIN: [number, number] = [Math.cos((123 * Math.PI) / 180), Math.sin((123 * Math.PI) / 180)];

/** How much of the picture is at each level of red, green and blue: `bins` heights each, 0 to 1. The two ends don't set the height. */
export function histogram(px: Uint8ClampedArray, bins: number): [number[], number[], number[]] {
  const h = [0, 1, 2].map(() => new Array<number>(bins).fill(0)) as [number[], number[], number[]];
  for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) h[c][Math.min(bins - 1, Math.floor((px[i + c] / 256) * bins))]++;
  const top = Math.max(1, ...h.flatMap((v) => v.slice(1, -1)));
  return h.map((v) => v.map((n) => Math.min(1, n / top))) as [number[], number[], number[]];
}

/** The share of the picture cut off to white (every channel at its top) and to black (every channel at its bottom), as the stripes on the picture show it. */
export function clipped(px: Uint8ClampedArray): { black: number; white: number } {
  let black = 0;
  let white = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (Math.min(px[i], px[i + 1], px[i + 2]) >= 254) white++;
    else if (Math.max(px[i], px[i + 1], px[i + 2]) <= 1) black++;
  }
  const n = px.length / 4 || 1;
  return { black: black / n, white: white / n };
}
