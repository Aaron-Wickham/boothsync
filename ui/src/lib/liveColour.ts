/**
 * A camera's colour while it plays: its log or HDR made normal, its match and the look over the set. Its preview is as
 * filmed; each frame shown goes through one table (engine: boothsync/grade.py, the very one the export draws with) on
 * the graphics chip, onto a canvas over the video. One WebGL context does every picture on the page (browsers allow about 16).
 */
import { createContext } from "react";
import type { ColourSettings, ColourTables, Shot, SphereView } from "../api/types";
import { DRAWN_MOST, howOf, MASK, samePlace, wayAt, whereOf, type Place, type Way } from "./areas";
import { compile, DetailPasses, viewOf, WHOLE, type DetailAmounts, type View } from "./detail";
import { runOf } from "./editSelection";
import { recordingTime } from "./originalPlayer";
import type { PlayheadStore } from "./playhead";
import { lookAt, placeOn, reach, sameView } from "./sphere";

/** From `start` to `end` of the music, a recording has other tables. */
export interface ColourSpan extends ColourTables {
  start: number;
  end: number;
  /** the tables at its end, when its colour changes on the way, and the set's cut it changes over (a clip shows a part of it) */
  to?: ColourTables;
  over?: [number, number];
}

export interface LiveColour {
  /** the address of the table for the recording's preview; null when nothing changes it */
  preview: string | null;
  /** and for its own files */
  original: string | null;
  /** the Colour step's: as filmed, with the conversion alone */
  before?: { preview: string | null; original: string | null };
  /** where a section, a stretch of light or a cut of the set has a colour of its own */
  finer?: { sections: ColourSpan[]; cuts: ColourSpan[] };
  /** the same over the cuts on screen (`placeColours`): the first that holds a time is the one */
  spans?: ColourSpan[];
}

/** The address of "nothing changes it": the Colour step draws every picture itself, so a first move shows at once. */
export const AS_IS = "as-is";

/** recording id -> what its picture still needs; empty until the project's colour is read */
export const LiveColourContext = createContext<Record<string, LiveColour>>({});
/** Where in the music the pictures are: which section and cut they are drawn for. */
export type ColourClock = Pick<PlayheadStore, "get" | "subscribe">;
export const ColourClockContext = createContext<ColourClock | null>(null);

/** How the tables are written (`grade.packed`). The app keeps an answer for good under its address: raise it when that changes. */
const PACKED = "2";

/** `stage`: for the Colour step, every picture has an address (`AS_IS` where nothing changes it), and `before` its own. */
export function liveColours(projectId: string, view: ColourSettings | null, stage = false): Record<string, LiveColour> {
  const none = stage ? AS_IS : null;
  const url = (rec: string, of: "preview" | "original", tag: string | null, before = false) =>
    tag ? `/api/projects/${encodeURIComponent(projectId)}/colour/cube/${encodeURIComponent(rec)}?${new URLSearchParams({ of, v: tag, as: PACKED, ...(before && { before: "true" }) })}` : none;
  const both = (rec: string, t: { preview: string | null; original: string | null }, before = false) => ({ preview: url(rec, "preview", t.preview, before), original: url(rec, "original", t.original, before) });
  const out: Record<string, LiveColour> = {};
  for (const c of view?.cameras ?? [])
    for (const [rec, t] of Object.entries(c.live ?? {})) out[rec] = { ...both(rec, t), ...(stage && { before: both(rec, t.before ?? { preview: null, original: null }, true) }) };
  const drawn = (rec: string, t: ColourTables) => ({ preview: url(rec, "preview", t.preview) ?? AS_IS, original: url(rec, "original", t.original) ?? AS_IS });
  const finer = (list: { start: number; end: number; recs: Record<string, ColourTables & { to?: ColourTables }> }[], rec: string) =>
    list.flatMap((x) => (x.recs[rec] ? [{ start: x.start, end: x.end, ...drawn(rec, x.recs[rec]), ...(x.recs[rec].to && { to: drawn(rec, x.recs[rec].to) }) }] : []));
  const { cuts = [], spans = [] } = view?.grade ?? {};
  const sections = spans.length ? spans : (view?.grade?.sections ?? []);
  if (sections.length || cuts.length)
    for (const rec of Object.keys(out)) {
      const f = { sections: finer(sections, rec), cuts: finer(cuts, rec) };
      // its picture is drawn all the way, so nothing changes hands at a cut
      if (f.sections.length || f.cuts.length) out[rec] = { ...out[rec], preview: out[rec].preview ?? AS_IS, original: out[rec].original ?? AS_IS, finer: f };
    }
  return out;
}

/**
 * The finer colours over the cuts on screen, the set's or a clip's. As in the export (engine: export/common.py
 * `apply_cuts`), a cut has one colour from end to end: it is in the section and in the set's cut its middle is in,
 * and a clip's cut in the section of that whole cut of the set.
 * `beyond`: the first cut's colour also before it, and the last one's after it, as an export holds the picture there.
 */
export function placeColours(colours: Record<string, LiveColour>, shots: Shot[], beyond = false, set: Shot[] | null = null): Record<string, LiveColour> {
  if (!Object.values(colours).some((c) => c.finer)) return colours;
  // a clip's cut is in the section and the light of the set's cut its middle is in (`set`: the full set's cuts)
  const whole: [number, number][] = [];
  if (set && set !== shots)
    for (let i = 0; i < set.length; ) {
      const b = runOf(set, i)[1];
      whole.push([set[i].start, set[b].end]);
      i = b + 1;
    }
  const inSet = (mid: number) => {
    const w = whole.find(([a, z]) => a - 1e-6 <= mid && mid < z - 1e-6);
    return w ? (w[0] + w[1]) / 2 : mid;
  };
  const runs: { start: number; end: number; mid: number; recs: Set<string | null> }[] = [];
  for (let i = 0; i < shots.length; ) {
    const b = runOf(shots, i)[1];
    runs.push({ start: shots[i].start, end: shots[b].end, mid: inSet((shots[i].start + shots[b].end) / 2), recs: new Set(shots.slice(i, b + 1).map((s) => s.recording_id)) });
    i = b + 1;
  }
  if (beyond && runs.length) {
    runs[0].start = -FAR;
    runs[runs.length - 1].end = FAR;
  }
  const edge = (t: number) => {
    const r = runs.find((x) => x.start < t && t < x.end);
    return !r ? t : r.mid < t - 1e-6 ? r.end : r.start;
  };
  const setEdge = (t: number) => {
    const w = whole.find(([a, z]) => a < t && t < z);
    return !w ? t : (w[0] + w[1]) / 2 < t - 1e-6 ? w[1] : w[0];
  };
  return Object.fromEntries(
    Object.entries(colours).map(([rec, c]) => {
      if (!c.finer) return [rec, c];
      const cuts = runs.flatMap((r) => {
        const own = (beyond || r.recs.has(rec)) && c.finer!.cuts.find((x) => x.start - 1e-6 <= r.mid && r.mid < x.end - 1e-6);
        return own ? [{ ...own, start: r.start, end: r.end, ...(own.to && { over: [own.start, own.end] as [number, number] }) }] : [];
      });
      const sections = whole.length
        ? runs.flatMap((r) => {
            // a clip: each of its cuts has the section the set shows at the middle of the set's cut it is in
            const s = c.finer!.sections.map((x) => ({ ...x, start: setEdge(x.start), end: setEdge(x.end) })).find((x) => x.start - 1e-6 <= r.mid && r.mid < x.end - 1e-6);
            return s ? [{ ...s, start: r.start, end: r.end }] : [];
          })
        : c.finer.sections.map((s) => ({ ...s, start: edge(s.start), end: edge(s.end) })).filter((s) => s.end > s.start);
      return [rec, { ...c, spans: [...cuts, ...sections] }];
    }),
  );
}

/** further than any set (engine: api/colour.py `_spans`) */
const FAR = 1e6;
const spanAt = <T extends { start: number; end: number }>(spans: T[] | undefined, t: number): T | null => spans?.find((s) => s.start - 1e-6 <= t && t < s.end - 1e-6) ?? null;
/** A recording's tables at a time. */
export const colourAt = (c: LiveColour | undefined, t: number): (ColourTables & { to?: ColourTables }) | null => spanAt(c?.spans, t) ?? c ?? null;

/** The name of the colour at such an address, for a picture the engine colours itself (a held frame). */
export const colourName = (url: string | null | undefined) => (url === AS_IS ? AS_IS : url ? new URLSearchParams(url.split("?")[1]).get("v") : null);

export interface Cube {
  size: number;
  /** 16-bit floats, as the chip takes them; then each area's table */
  rgba: Uint16Array;
  /** where the areas are; absent when there are none */
  areas?: Place[];
  /** where the DJ is; there when an area follows them */
  way?: Way;
  /** what a table can't hold, drawn after it; absent when there is none */
  detail?: DetailAmounts;
}

const HEADER = 20;
const PLACE = 40;
/** What GET /colour/cube answers: the size and how many areas there are as 2 bytes each, the Detail as four 32-bit floats, then size³ RGBA values of 16 bits, red varying fastest. Each area follows: where it is as ten 32-bit floats, and its table. Then, when one follows the DJ, their way: points a second as a 32-bit float, how many as 4 bytes, and each as two 32-bit floats. */
export function parseCube(buf: ArrayBuffer): Cube {
  const size = buf.byteLength >= 4 ? new DataView(buf).getUint16(0, true) : 0;
  const table = size ** 3 * 8;
  const n = buf.byteLength >= 4 ? new DataView(buf).getUint16(2, true) : 0;
  const after = HEADER + table + n * (PLACE + table);
  const rest = buf.byteLength - after;
  const points = rest >= 8 ? new DataView(buf).getUint32(after + 4, true) : 0;
  if (size < 2 || (rest !== 0 && (!points || rest !== 8 + 8 * points))) throw new Error("not a color conversion");
  const floats = (at: number, many: number) => Array.from({ length: many }, (_, i) => new DataView(buf).getFloat32(at + 4 * i, true));
  const detail = floats(4, 4) as DetailAmounts;
  const more = detail.some(Boolean) && { detail };
  if (!n) return { size, rgba: new Uint16Array(buf, HEADER), ...more };
  const rgba = new Uint16Array(((n + 1) * table) / 2);
  for (let i = 0; i <= n; i++) rgba.set(new Uint16Array(buf, HEADER + i * (PLACE + table), table / 2), (i * table) / 2);
  return { size, rgba, ...more, areas: Array.from({ length: n }, (_, i) => floats(HEADER + table + i * (PLACE + table), 10) as Place), ...(points && { way: { rate: floats(after, 1)[0], points: new Float32Array(buf.slice(after + 8)) } }) };
}

// ---- 360 footage: its <video> holds the whole sphere, and what shows is the view its angle has of it (lib/sphere) ----

/** a place of the DJ's, as it is on the picture that is drawn */
type Dj = (at: [number, number]) => [number, number];
/** a view, or the one at a time of the recording */
export type Looks = SphereView | LooksAt;
export interface LooksAt {
  (t: number): SphereView;
  /** what is on now (a cut with an aim of its own): the picture is drawn again when that changes */
  cut?: () => unknown;
}
const looks = new WeakMap<HTMLVideoElement, Looks>();
const drawsOf = new WeakMap<HTMLVideoElement, () => void>();
/** the angle's own view: the DJ's way is places in that one */
const stills = new WeakMap<HTMLVideoElement, SphereView>();
/** Which way `video` looks; null for a flat picture. `still`: its angle's own view. Drawn again at once. */
export function showView(video: HTMLVideoElement, look: Looks | null, still: SphereView | null = typeof look === "function" ? null : look): void {
  if (look) looks.set(video, look);
  else looks.delete(video);
  if (still) stills.set(video, still);
  else stills.delete(video);
  drawsOf.get(video)?.();
}
const lookOf = (video: HTMLVideoElement, t: number): SphereView | null => {
  const look = looks.get(video);
  return typeof look === "function" ? look(t) : (look ?? null);
};
/** The DJ's place in the angle's own view, as the place in what `video` shows of them at `t` (engine: aim.item_way). */
export function djIn(video: HTMLVideoElement, at: [number, number], t: number): [number, number] {
  const [look, still] = [lookOf(video, t), stills.get(video)];
  if (!look || !still || sameView(look, still)) return at;
  return placeOn(look, 16 / 9, ...lookAt(still, 16 / 9, ...at)) ?? [-1, -1];
}
export const redrawView = (video: HTMLVideoElement): void => drawsOf.get(video)?.();
/** The size of the picture `video` shows: a flat 16:9 one for 360 footage, half as wide as the sphere. */
export function pictureSize(video: HTMLVideoElement): { w: number; h: number } {
  const w = video.videoWidth;
  return looks.has(video) ? { w: w / 2, h: (w / 2) * (9 / 16) } : { w, h: video.videoHeight };
}
/** The whole sphere is never shown as it is: the video stays see-through while there is no canvas over it. */
const bare = (video: HTMLVideoElement) => (looks.has(video) ? "0" : "");
export const uncover = (video: HTMLVideoElement) => void (video.style.opacity = bare(video));

/** The canvas's size for a picture shown in a box: no finer than the screen or the picture, in the picture's own shape. */
export function canvasSize(video: { w: number; h: number }, box: { w: number; h: number }, dpr: number): { w: number; h: number } {
  const k = Math.min(1, Math.max((box.w * dpr) / video.w, (box.h * dpr) / video.h) || 1);
  return { w: Math.max(1, Math.round(video.w * k)), h: Math.max(1, Math.round(video.h * k)) };
}

/** name -> its table, and how big it is once it is here */
const cubes = new Map<string, { table: Promise<Cube>; bytes: number }>();
/** How much of the tables is kept, the last used ones: one with many areas is a hundred times a plain one. A test makes it smaller. */
export const keptTables = { bytes: 256 * 1024 * 1024 };
/** the chip keeps the same, but never fewer than the cameras that play at once: they would be sent again for every frame */
const ON_CHIP = 8;
/** Drop the tables used longest ago until the rest fit, leaving `least`. */
function trim<K, V>(kept: Map<K, V>, bytesOf: (k: K, v: V) => number, least: number, drop: (k: K, v: V) => void) {
  let sum = 0;
  for (const [k, v] of kept) sum += bytesOf(k, v);
  for (const [k, v] of kept) {
    if (sum <= keptTables.bytes || kept.size <= least) return;
    sum -= bytesOf(k, v);
    kept.delete(k);
    drop(k, v);
  }
}

/** Every colour where it is. */
const asIs: Cube = { size: 2, rgba: Uint16Array.from({ length: 32 }, (_, i) => (i % 4 === 3 || (i >> 2) & (1 << (i % 4)) ? 0x3c00 : 0)) };

export function loadCube(url: string): Promise<Cube> {
  if (url === AS_IS) return Promise.resolve(asIs);
  const tag = colourName(url) ?? url; // the clips of one camera share a table
  const had = cubes.get(tag);
  if (had) {
    cubes.delete(tag);
    cubes.set(tag, had); // the last used is the last to go
    return had.table;
  }
  const forget = () => {
    if (cubes.get(tag) === kept) cubes.delete(tag);
  };
  const table = fetch(url).then(async (r) => {
    if (!r.ok) throw new Error(`colour ${r.status}`);
    if (r.headers.get("cache-control") === "no-store") forget(); // not the colour of that name: shown, not kept
    const cube = parseCube(await r.arrayBuffer());
    kept.bytes = cube.rgba.byteLength + (cube.way?.points.byteLength ?? 0);
    trim(cubes, (_, k) => k.bytes, 1, () => {});
    return cube;
  });
  const kept = { table, bytes: 0 };
  cubes.set(tag, kept);
  table.catch(forget); // asked for again next time
  return table;
}

const VERTEX = `#version 300 es
out vec2 at;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  at = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
// by tetrahedra, as ffmpeg's lut3d reads the same table: from the near corner of the cell to the far one, the channel
// that is furthest along first
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D picture;
uniform sampler3D cube;
uniform float size;
uniform bool warn;
uniform int areas;
uniform bool sphere;
uniform vec3 look; // yaw, pitch, roll
uniform vec2 reach;
uniform vec2 texel; // one of the canvas's, in 'at'
in vec2 at;
out vec4 colour;
${MASK}
// as lib/sphere.ts lookAt
vec3 seen(vec2 p) {
  vec2 q = vec2(2.0 * p.x - 1.0, 1.0 - 2.0 * p.y) * reach;
  float c = cos(look.z), s = sin(look.z);
  vec3 d = vec3(q.x * c + q.y * s, q.y * c - q.x * s, 1.0);
  c = cos(look.y);
  s = sin(look.y);
  d = normalize(vec3(d.x, d.y * c + d.z * s, d.z * c - d.y * s));
  return textureLod(picture, vec2(fract((atan(d.x, d.z) + look.x) / 6.283185307 + 0.5), 0.5 - asin(clamp(d.y, -1.0, 1.0)) / 3.141592654), 0.0).rgb;
}
vec3 filmed() {
  if (!sphere) return texture(picture, at).rgb;
  // four looks a dot: a small picture of a wide view would flicker with one
  vec2 q = texel * 0.25;
  return (seen(at + q) + seen(at - q) + seen(at + vec2(q.x, -q.y)) + seen(at + vec2(-q.x, q.y))) * 0.25;
}
vec3 cell(ivec3 p) { return texelFetch(cube, p, 0).rgb; }
void main() {
  vec3 x = clamp(filmed(), 0.0, 1.0) * (size - 1.0);
  ivec3 near = min(ivec3(x), ivec3(int(size) - 2));
  vec3 f = x - vec3(near);
  ivec3 first = f.r >= f.g ? (f.r >= f.b ? ivec3(1, 0, 0) : ivec3(0, 0, 1)) : (f.g >= f.b ? ivec3(0, 1, 0) : ivec3(0, 0, 1));
  ivec3 last = f.r < f.g ? (f.r < f.b ? ivec3(1, 0, 0) : ivec3(0, 0, 1)) : (f.g < f.b ? ivec3(0, 1, 0) : ivec3(0, 0, 1));
  float a = max(f.r, max(f.g, f.b));
  float c = min(f.r, min(f.g, f.b));
  float b = f.r + f.g + f.b - a - c;
  vec3 sum = vec3(0.0);
  for (int i = 0; i <= areas; i++) { // the tables stand on each other: the picture's, then each area's
    float m = i == 0 ? 1.0 : mask(i - 1, at);
    if (m <= 0.0) continue;
    ivec3 here = near + ivec3(0, 0, i * int(size));
    vec3 v = cell(here) * (1.0 - a) + cell(here + first) * (a - b) + cell(here + 1 - last) * (b - c) + cell(here + 1) * c;
    if (i == 0) sum = v;
    else sum += m * (v - sum); // over the ones before it
  }
  colour = vec4(sum, 1.0);
  if (warn && mod(gl_FragCoord.x + gl_FragCoord.y, 12.0) < 6.0) {
    if (min(colour.r, min(colour.g, colour.b)) > 0.995) colour.rgb = vec3(0.0);
    else if (max(colour.r, max(colour.g, colour.b)) < 0.005) colour.rgb = vec3(1.0);
  }
}`;

/** Another table, and how much of the way to it the picture is (0 to 1). */
interface Toward {
  cube: Cube;
  by: number;
}

class Painter {
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly gl: WebGL2RenderingContext;
  private readonly size: WebGLUniformLocation | null;
  private readonly warn: WebGLUniformLocation | null;
  private readonly ball: Record<"on" | "look" | "reach" | "texel", WebGLUniformLocation | null>;
  private readonly picture: WebGLTexture;
  private readonly areas: Record<"n" | "where" | "how" | "aspect", WebGLUniformLocation | null>;
  /** by its values: an area being moved keeps them */
  private readonly textures = new Map<Uint16Array, WebGLTexture>();
  private readonly program: WebGLProgram;
  /** null until a picture has Detail; false where the chip can't */
  private passes: DetailPasses | null | false = null;

  constructor() {
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("no WebGL 2");
    this.gl = gl;
    const program = compile(gl, VERTEX, FRAGMENT);
    this.program = program;
    gl.useProgram(program);
    gl.bindVertexArray(gl.createVertexArray());
    gl.uniform1i(gl.getUniformLocation(program, "picture"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "cube"), 1);
    this.size = gl.getUniformLocation(program, "size");
    this.warn = gl.getUniformLocation(program, "warn");
    this.ball = { on: gl.getUniformLocation(program, "sphere"), look: gl.getUniformLocation(program, "look"), reach: gl.getUniformLocation(program, "reach"), texel: gl.getUniformLocation(program, "texel") };
    this.areas = { n: gl.getUniformLocation(program, "areas"), where: gl.getUniformLocation(program, "where"), how: gl.getUniformLocation(program, "how"), aspect: gl.getUniformLocation(program, "aspect") };
    gl.activeTexture(gl.TEXTURE0);
    this.picture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.picture);
    this.reads(gl.TEXTURE_2D, gl.LINEAR);
  }

  get lost(): boolean {
    return this.gl.isContextLost();
  }

  private reads(target: number, how: number) {
    const { gl } = this;
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(target, p, how);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) if (target === gl.TEXTURE_3D || p !== gl.TEXTURE_WRAP_R) gl.texParameteri(target, p, gl.CLAMP_TO_EDGE);
  }

  private use(cube: Cube, w: number, h: number, time: number, dj: Dj) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE1);
    const areas = cube.areas ?? [];
    let t = this.textures.get(cube.rgba);
    if (!t) {
      t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, t);
      this.reads(gl.TEXTURE_3D, gl.NEAREST);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, cube.size, cube.size, cube.size * (areas.length + 1), 0, gl.RGBA, gl.HALF_FLOAT, cube.rgba);
      this.textures.set(cube.rgba, t);
      trim(this.textures, (rgba) => rgba.byteLength, ON_CHIP, (_, tex) => gl.deleteTexture(tex));
    } else {
      gl.bindTexture(gl.TEXTURE_3D, t);
      this.textures.delete(cube.rgba);
      this.textures.set(cube.rgba, t);
    }
    gl.uniform1f(this.size, cube.size);
    gl.uniform1i(this.areas.n, Math.min(DRAWN_MOST, areas.length));
    if (areas.length) {
      gl.uniform4fv(this.areas.where, whereOf(areas.slice(0, DRAWN_MOST), cube.way && dj(wayAt(cube.way, time))));
      gl.uniform4fv(this.areas.how, howOf(areas.slice(0, DRAWN_MOST)));
      gl.uniform1f(this.areas.aspect, w / h);
    }
  }

  /** a table that is not coming back (one made while a control was dragged) */
  forget(cube: Cube) {
    const t = this.textures.get(cube.rgba);
    if (t) this.gl.deleteTexture(t);
    this.textures.delete(cube.rgba);
  }

  /** The chip can't draw Detail: the colour is right, without it. */
  get noDetail(): boolean {
    return this.passes === false;
  }

  private detail(): DetailPasses | false {
    if (this.passes === null)
      try {
        this.passes = new DetailPasses(this.gl, VERTEX);
      } catch {
        this.passes = false; // the colour is still right
      }
    return this.passes;
  }

  /** The picture through one table, and its Detail; `part`: only that share from the left. */
  private one(cube: Cube, w: number, h: number, y: number, view: View, warn: boolean, t: number, dj: Dj, part = 1, toward: Toward | null = null) {
    const { gl } = this;
    const passes = cube.detail ? this.detail() : false;
    if (passes) passes.into(w, h);
    else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, y, w, h);
    }
    gl.useProgram(this.program);
    this.use(cube, w, h, t, dj);
    gl.uniform1i(this.warn, warn && !passes ? 1 : 0);
    if (!passes && part < 1) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, y, Math.round(w * part), h);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (toward && toward.by > 0) {
      // on top, as much of it as there is by now
      this.use(toward.cube, w, h, t, dj);
      gl.enable(gl.BLEND);
      gl.blendColor(0, 0, 0, Math.min(1, toward.by));
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    }
    gl.disable(gl.SCISSOR_TEST);
    if (passes) passes.onto(w, h, y, cube.detail!, view, warn, part);
  }

  /** `toward`: what the colour is on its way to. `view`: where the picture is in its frame, for a vignette. `left`: another table for the picture's left half. `warn`: stripes over pure white and pure black. `t`: the time of the recording the picture is from. */
  paint(video: HTMLVideoElement, cube: Cube, onto: CanvasRenderingContext2D, { left, warn = false, view = WHOLE, toward, t = recordingTime(video) }: { left?: Cube | null; warn?: boolean; view?: View; toward?: Toward | null; t?: number } = {}) {
    this.draw(video, lookOf(video, t), cube, onto, { left, warn, view, toward, t });
  }

  /** A still of the whole sphere, from one view. */
  still(image: TexImageSource, look: SphereView, cube: Cube, onto: CanvasRenderingContext2D) {
    this.draw(image, look, cube, onto, { warn: false, view: WHOLE, t: 0 });
  }

  private draw(image: TexImageSource, look: SphereView | null, cube: Cube, onto: CanvasRenderingContext2D, { left, warn, view, toward, t }: { left?: Cube | null; warn: boolean; view: View; toward?: Toward | null; t: number }) {
    const { gl } = this;
    const { width: w, height: h } = onto.canvas;
    const dj: Dj = (at) => (image instanceof HTMLVideoElement ? djIn(image, at, t) : at);
    // only ever grown: another size each time would remake its memory for every picture in turn
    if (this.canvas.width < w) this.canvas.width = w;
    if (this.canvas.height < h) this.canvas.height = h;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.picture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, look ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.useProgram(this.program);
    gl.uniform1i(this.ball.on, look ? 1 : 0);
    if (look) {
      const rad = Math.PI / 180;
      gl.uniform3f(this.ball.look, look.yaw * rad, look.pitch * rad, look.roll * rad);
      gl.uniform2f(this.ball.reach, ...reach(look, w / h));
      gl.uniform2f(this.ball.texel, 1 / w, 1 / h);
    }
    const y = this.canvas.height - h;
    this.one(cube, w, h, y, view, warn, t, dj, 1, toward);
    if (left) this.one(left, w, h, y, view, warn, t, dj, 0.5);
    onto.drawImage(this.canvas, 0, 0, w, h, 0, 0, w, h);
  }
}

let painter: Painter | null = null;
/** null where the chip can't: the picture then shows as it was filmed */
function getPainter(): Painter | null {
  if (painter?.lost) painter = null;
  try {
    painter ??= new Painter();
  } catch {
    return null;
  }
  return painter;
}

/** One view of a still of the whole sphere, as filmed. False where the chip can't. */
export function paintStill(image: TexImageSource, look: SphereView, canvas: HTMLCanvasElement): boolean {
  const p = getPainter();
  const onto = p && canvas.getContext("2d", { alpha: false });
  if (!p || !onto || !canvas.width || !canvas.height) return false;
  try {
    p.still(image, look, asIs, onto);
    return true;
  } catch {
    return false;
  }
}

/** Whether the pictures can be drawn in their colour here at all. */
export const canShowColour = () => getPainter() !== null;

/** Why a picture on screen isn't in its whole colour: this Mac can't draw it, or not its Detail, or a table didn't come. */
export type ColourTrouble = "chip" | "detail" | "table";
interface Trouble {
  /** the tables that didn't come, by address */
  tables: Set<string>;
  /** what the chip couldn't draw */
  drawing: "chip" | "detail" | null;
  /** ask again for the tables that didn't come */
  retry: () => void;
}
/** one for each picture that is up */
const troubles = new Set<Trouble>();
const toldTrouble = new Set<() => void>();
const troubleChanged = () => toldTrouble.forEach((tell) => tell());
export function colourTrouble(): ColourTrouble | null {
  const all = [...troubles];
  return all.some((t) => t.drawing === "chip") ? "chip" : all.some((t) => t.tables.size) ? "table" : all.some((t) => t.drawing) ? "detail" : null;
}
export function onColourTrouble(tell: () => void): () => void {
  toldTrouble.add(tell);
  return () => void toldTrouble.delete(tell);
}
/** Ask again for every table that didn't come. */
export const retryColours = () => troubles.forEach((t) => t.retry());

// ---- the Colour step: how the pictures show, and a grade that isn't saved yet. Kept out of React: a drag changes them 60 times a second ----

export type Compare = "after" | "before" | "split";
const stage: { compare: Compare; warn: boolean } = { compare: "after", warn: false };
/** `rec:of` -> the table being tried on it, and the only stretch it is for */
const drafts = new Map<string, { cube: Cube; within: [number, number] | null }>();
const redraw = new Set<() => void>();
const changed = () => redraw.forEach((draw) => draw());

export function setStage(to: Partial<typeof stage>): void {
  Object.assign(stage, to);
  changed();
}

/** Show a table on a recording in place of its own; null: its own again. */
export function setDraft(rec: string, of: "preview" | "original", cube: Cube | null, within: [number, number] | null = null): void {
  const key = `${rec}:${of}`;
  const had = drafts.get(key);
  if (cube) drafts.set(key, { cube, within });
  else drafts.delete(key);
  changed();
  if (had && had.cube.rgba !== cube?.rgba) painter?.forget(had.cube);
}

export function clearDrafts(): void {
  if (!drafts.size) return;
  const had = [...drafts.values()];
  drafts.clear();
  changed();
  for (const d of had) painter?.forget(d.cube);
}

const tables = new WeakMap<HTMLCanvasElement, () => { cube: Cube; toward: Toward | null } | null>();
/** Put an area of the picture there is on `canvas` somewhere else, until the draft goes. False when it isn't one of them. */
export function moveDrawn(canvas: HTMLCanvasElement, rec: string, of: "preview" | "original", from: Place, to: Place, within: [number, number] | null): boolean {
  const now = tables.get(canvas)?.();
  // two in one place can't be told apart: the engine draws those
  const where = (c: Cube | undefined) => {
    const at = (c?.areas ?? []).flatMap((a, i) => (samePlace(a, from) ? [i] : []));
    return at.length === 1 ? at[0] : -1;
  };
  // on a cut that changes: the end that is nearer first
  const cube = (now?.toward && now.toward.by > 0.5 ? [now.toward.cube, now.cube] : [now?.cube, now?.toward?.cube]).find((c) => where(c) >= 0);
  if (!cube?.areas) return false;
  const i = where(cube);
  setDraft(rec, of, { ...cube, areas: cube.areas.map((a, k) => (k === i ? to : a)) }, within);
  return true;
}

/** Where the DJ is in the picture on `canvas` now; null when nothing on it follows them. */
export function djNow(canvas: HTMLCanvasElement): [number, number] | null {
  const now = tables.get(canvas)?.();
  const way = now?.cube.way ?? now?.toward?.cube.way;
  const video = canvas.previousElementSibling;
  return way && video instanceof HTMLVideoElement ? djIn(video, wayAt(way, recordingTime(video)), recordingTime(video)) : null;
}

/** The canvas's picture as graded, without the stripes or the split: a copy no larger than `onto`. False when there is none. */
export function readGraded(canvas: HTMLCanvasElement, onto: CanvasRenderingContext2D): boolean {
  const video = canvas.previousElementSibling;
  const now = tables.get(canvas)?.();
  if (!stage.warn && stage.compare !== "split") return canvas.width > 1 && canvas.style.visibility !== "hidden" && (onto.drawImage(canvas, 0, 0, onto.canvas.width, onto.canvas.height), true);
  if (!now || !(video instanceof HTMLVideoElement) || video.readyState < 2) return false;
  getPainter()?.paint(video, now.cube, onto, { view: now.cube.detail && viewOf(canvas), toward: now.toward });
  return true;
}

/** The colour (0 to 1) the recording has at a spot of its picture (`x`, `y` 0 to 1), before any table: the middle of a small patch. */
export function filmedAt(video: HTMLVideoElement, x: number, y: number): [number, number, number] | null {
  const p = getPainter();
  const small = document.createElement("canvas");
  const { w, h } = canvasSize(pictureSize(video), { w: 480, h: 270 }, 1);
  Object.assign(small, { width: w, height: h });
  const onto = small.getContext("2d", { willReadFrequently: true });
  if (!p || !onto || video.readyState < 2) return null;
  p.paint(video, asIs, onto);
  const px = onto.getImageData(Math.min(w - 3, Math.max(0, Math.round(x * w) - 1)), Math.min(h - 3, Math.max(0, Math.round(y * h) - 1)), 3, 3).data;
  const mean = (c: number) => Array.from({ length: 9 }, (_, i) => px[i * 4 + c]).reduce((a, b) => a + b, 0) / 9 / 255;
  return [mean(0), mean(1), mean(2)];
}

/**
 * Keep `canvas` showing `video`'s picture in its colour until the returned function is called. The video goes
 * see-through only once the canvas has its picture, so nothing blinks. `spans`: other tables where `clock` is inside one.
 */
export function colourVideo(video: HTMLVideoElement, canvas: HTMLCanvasElement, url: string, more: { before?: string | null; draft?: string; spans?: { start: number; end: number; url: string; to?: string; over?: [number, number] }[]; clock?: ColourClock | null } = {}): () => void {
  let on = true;
  let cube: Cube | null = null;
  let before: Cube | null = null;
  let frame = 0;
  const follows = typeof video.requestVideoFrameCallback === "function";
  const trouble: Trouble = {
    tables: new Set(),
    drawing: null,
    retry: () => {
      if (trouble.tables.has(url)) loadOwn();
      if (more.before && trouble.tables.has(more.before)) loadBefore();
      for (const [u, c] of finer) if (c === false) get({ url: u });
    },
  };
  troubles.add(trouble);
  const missing = (of: string, is: boolean) => {
    if (!on || is === trouble.tables.has(of)) return;
    if (is) trouble.tables.add(of);
    else trouble.tables.delete(of);
    troubleChanged();
  };
  const drew = (drawing: Trouble["drawing"]) => {
    if (drawing === trouble.drawing) return;
    trouble.drawing = drawing;
    troubleChanged();
  };
  const hide = () => {
    canvas.style.visibility = "hidden";
    uncover(video);
  };
  const { clock } = more;
  const spans = (clock && more.spans) || [];
  /** the spans' tables: null while one is on its way, false when it can't be had */
  const finer = new Map<string, Cube | null | false>();
  let span = spanAt(spans, clock?.get() ?? 0);
  const get = (s: { url: string } | null | undefined) => {
    if (!s || finer.get(s.url) || finer.get(s.url) === null) return;
    if (!finer.has(s.url)) finer.set(s.url, null); // one that failed keeps the picture drawn while it is asked for again
    loadCube(s.url).then(
      (c) => (finer.set(s.url, c), missing(s.url, false)),
      () => (finer.set(s.url, false), missing(s.url, true)),
    ).then(draw);
  };
  const both = (s: (typeof spans)[number] | null) => {
    get(s);
    if (s?.to) get({ url: s.to });
  };
  /** The table for where the music is, and the next one before it is needed. */
  const ahead = () => {
    const t = clock?.get() ?? 0;
    both(span);
    both(spans.reduce<(typeof spans)[number] | null>((a, s) => (s.start > t && (!a || s.start < a.start) ? s : a), null));
  };
  const drafted = () => {
    const d = more.draft ? drafts.get(more.draft) : undefined;
    const t = clock?.get();
    return d && (!d.within || t === undefined || (d.within[0] - 1e-6 <= t && t < d.within[1] - 1e-6)) ? d.cube : null;
  };
  /** the table in force now; null keeps the picture there is until the right one is here */
  const table = () => {
    const own = span && finer.get(span.url);
    const end = span?.to ? finer.get(span.to) : false;
    const tried = (stage.compare === "before" && before) || drafted();
    if (tried) return { cube: tried, toward: null };
    if (own && end !== null) {
      const [a, b] = span?.over ?? [0, 0];
      return { cube: own, toward: end && b > a ? { cube: end, by: ((clock?.get() ?? a) - a) / (b - a) } : null };
    }
    const still = span && own !== false && video.paused ? null : cube;
    return still && { cube: still, toward: null };
  };
  /** `t`: the time of the frame that is up, where the browser says */
  const drawAt = (t?: number) => {
    const now = table();
    const split = stage.compare === "split" && !!canvas.closest(".on-air"); // the small pictures stay whole
    if (!on || !now || video.hidden || video.readyState < 2 || !video.videoWidth) return;
    const p = getPainter();
    const onto = p && canvas.getContext("2d", { alpha: false });
    if (!p || !onto) return drew("chip"), hide();
    const { w, h } = canvasSize(pictureSize(video), { w: canvas.clientWidth, h: canvas.clientHeight }, window.devicePixelRatio || 1);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    try {
      p.paint(video, now.cube, onto, { left: split ? before : null, warn: stage.warn, view: now.cube.detail && viewOf(canvas), toward: now.toward, t });
    } catch {
      return drew("chip"), hide();
    }
    drew(now.cube.detail && p.noDetail ? "detail" : null);
    canvas.style.visibility = "";
    video.style.opacity = "0";
  };
  const draw = () => drawAt();
  drawsOf.set(video, draw);
  const next = () => {
    if (!on || !follows) return;
    frame = video.requestVideoFrameCallback((_, shown) => {
      drawAt(shown && recordingTime(video, shown.mediaTime));
      next();
    });
  };
  const seen = ["loadeddata", "seeked", "pause"] as const;
  for (const e of seen) video.addEventListener(e, draw);
  video.addEventListener("emptied", hide);
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => video.paused && draw()) : null;
  resized?.observe(canvas);
  if (more.draft) {
    redraw.add(draw);
    tables.set(canvas, table);
  }
  // at a cut into another colour the picture is drawn again at once, not on its next frame
  let drawnFor = drafted();
  const moved = () => {
    const now = spanAt(spans, clock!.get());
    const tried = drafted();
    if (now === span && tried === drawnFor) return;
    span = now;
    drawnFor = tried;
    ahead();
    draw();
  };
  const unfollow = clock && (spans.length || more.draft) ? clock.subscribe(moved) : null;
  ahead();
  next();
  function loadOwn() {
    loadCube(url).then(
      (c) => {
        cube = c;
        missing(url, false);
        draw();
      },
      () => {
        missing(url, true);
        if (on) hide();
      },
    );
  }
  function loadBefore() {
    const from = more.before!;
    loadCube(from).then(
      (c) => {
        before = c;
        missing(from, false);
        if (stage.compare !== "after") draw();
      },
      () => missing(from, true), // Before then shows the grade: better than no picture
    );
  }
  loadOwn();
  if (more.before) loadBefore();
  return () => {
    on = false;
    troubles.delete(trouble);
    if (trouble.tables.size || trouble.drawing) troubleChanged();
    unfollow?.();
    redraw.delete(draw);
    if (follows) video.cancelVideoFrameCallback(frame);
    for (const e of seen) video.removeEventListener(e, draw);
    video.removeEventListener("emptied", hide);
    if (drawsOf.get(video) === draw) drawsOf.delete(video);
    resized?.disconnect();
  };
}
