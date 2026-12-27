/**
 * A camera's colour while it plays: its log or HDR made normal, its match and the look over the set. Its preview is as
 * filmed; each frame shown goes through one table (engine: boothsync/grade.py, the very one the export draws with) on
 * the graphics chip, onto a canvas over the video. One WebGL context does every picture on the page (browsers allow about 16).
 */
import { createContext } from "react";
import type { ColourSettings } from "../api/types";

export interface LiveColour {
  /** the address of the table for the recording's preview; null when nothing changes it */
  preview: string | null;
  /** and for its own files */
  original: string | null;
}

/** recording id -> what its picture still needs; empty until the project's colour is read */
export const LiveColourContext = createContext<Record<string, LiveColour>>({});

export function liveColours(projectId: string, view: ColourSettings | null): Record<string, LiveColour> {
  const url = (rec: string, of: "preview" | "original", tag: string | null) => tag && `/api/projects/${encodeURIComponent(projectId)}/colour/cube/${encodeURIComponent(rec)}?${new URLSearchParams({ of, v: tag })}`;
  const out: Record<string, LiveColour> = {};
  for (const c of view?.cameras ?? []) for (const [rec, t] of Object.entries(c.live ?? {})) out[rec] = { preview: url(rec, "preview", t.preview), original: url(rec, "original", t.original) };
  return out;
}

/** The name of the colour at such an address, for a picture the engine colours itself (a held frame). */
export const colourName = (url: string | null | undefined) => (url ? new URLSearchParams(url.split("?")[1]).get("v") : null);

export interface Cube {
  size: number;
  /** 16-bit floats, as the chip takes them */
  rgba: Uint16Array;
}

/** What GET /colour/cube answers: the size as 4 bytes, then size³ RGBA values of 16 bits, red varying fastest. */
export function parseCube(buf: ArrayBuffer): Cube {
  const size = buf.byteLength >= 4 ? new DataView(buf).getUint32(0, true) : 0;
  if (size < 2 || buf.byteLength !== 4 + size ** 3 * 8) throw new Error("not a colour conversion");
  return { size, rgba: new Uint16Array(buf, 4) };
}

/** The canvas's size for a picture shown in a box: no finer than the screen or the picture, in the picture's own shape. */
export function canvasSize(video: { w: number; h: number }, box: { w: number; h: number }, dpr: number): { w: number; h: number } {
  const k = Math.min(1, Math.max((box.w * dpr) / video.w, (box.h * dpr) / video.h) || 1);
  return { w: Math.max(1, Math.round(video.w * k)), h: Math.max(1, Math.round(video.h * k)) };
}

const cubes = new Map<string, Promise<Cube>>();
/** as many tables as are kept, the last used ones; more than the cameras that play at once */
const KEPT = 24;

export function loadCube(url: string): Promise<Cube> {
  const tag = colourName(url) ?? url; // the clips of one camera share a table
  const had = cubes.get(tag);
  if (had) {
    cubes.delete(tag);
    cubes.set(tag, had); // the last used is the last to go
    return had;
  }
  const p = fetch(url).then(async (r) => {
    if (!r.ok) throw new Error(`colour ${r.status}`);
    if (r.headers.get("cache-control") === "no-store") cubes.delete(tag); // not the colour of that name: shown, not kept
    return parseCube(await r.arrayBuffer());
  });
  cubes.set(tag, p);
  p.catch(() => cubes.delete(tag)); // asked for again next time
  while (cubes.size > KEPT) cubes.delete(cubes.keys().next().value!);
  return p;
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
in vec2 at;
out vec4 colour;
vec3 cell(ivec3 p) { return texelFetch(cube, p, 0).rgb; }
void main() {
  vec3 x = clamp(texture(picture, at).rgb, 0.0, 1.0) * (size - 1.0);
  ivec3 near = min(ivec3(x), ivec3(int(size) - 2));
  vec3 f = x - vec3(near);
  ivec3 first = f.r >= f.g ? (f.r >= f.b ? ivec3(1, 0, 0) : ivec3(0, 0, 1)) : (f.g >= f.b ? ivec3(0, 1, 0) : ivec3(0, 0, 1));
  ivec3 last = f.r < f.g ? (f.r < f.b ? ivec3(1, 0, 0) : ivec3(0, 0, 1)) : (f.g < f.b ? ivec3(0, 1, 0) : ivec3(0, 0, 1));
  float a = max(f.r, max(f.g, f.b));
  float c = min(f.r, min(f.g, f.b));
  float b = f.r + f.g + f.b - a - c;
  colour = vec4(cell(near) * (1.0 - a) + cell(near + first) * (a - b) + cell(near + 1 - last) * (b - c) + cell(near + 1) * c, 1.0);
}`;

class Painter {
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly gl: WebGL2RenderingContext;
  private readonly size: WebGLUniformLocation | null;
  private readonly textures = new Map<Cube, WebGLTexture>();

  constructor() {
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("no WebGL 2");
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const s = gl.createShader(kind)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "the colour program failed");
    gl.useProgram(program);
    gl.bindVertexArray(gl.createVertexArray());
    gl.uniform1i(gl.getUniformLocation(program, "picture"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "cube"), 1);
    this.size = gl.getUniformLocation(program, "size");
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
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

  private use(cube: Cube) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE1);
    let t = this.textures.get(cube);
    if (!t) {
      t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, t);
      this.reads(gl.TEXTURE_3D, gl.NEAREST);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, cube.size, cube.size, cube.size, 0, gl.RGBA, gl.HALF_FLOAT, cube.rgba);
      this.textures.set(cube, t);
      while (this.textures.size > KEPT) {
        const [old, tex] = this.textures.entries().next().value!;
        gl.deleteTexture(tex);
        this.textures.delete(old);
      }
    } else {
      gl.bindTexture(gl.TEXTURE_3D, t);
      this.textures.delete(cube);
      this.textures.set(cube, t);
    }
    gl.uniform1f(this.size, cube.size);
  }

  paint(video: HTMLVideoElement, cube: Cube, onto: CanvasRenderingContext2D) {
    const { gl } = this;
    const { width: w, height: h } = onto.canvas;
    // only ever grown: another size each time would remake its memory for every picture in turn
    if (this.canvas.width < w) this.canvas.width = w;
    if (this.canvas.height < h) this.canvas.height = h;
    this.use(cube);
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.viewport(0, this.canvas.height - h, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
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

/**
 * Keep `canvas` showing `video`'s picture in its colour until the returned function is called. The video goes
 * see-through only once the canvas has its picture, so nothing blinks.
 */
export function colourVideo(video: HTMLVideoElement, canvas: HTMLCanvasElement, url: string): () => void {
  let on = true;
  let cube: Cube | null = null;
  let frame = 0;
  const follows = typeof video.requestVideoFrameCallback === "function";
  const hide = () => {
    canvas.style.visibility = "hidden";
    video.style.opacity = "";
  };
  const draw = () => {
    if (!on || !cube || video.hidden || video.readyState < 2 || !video.videoWidth) return;
    const p = getPainter();
    const onto = p && canvas.getContext("2d", { alpha: false });
    if (!p || !onto) return hide();
    const { w, h } = canvasSize({ w: video.videoWidth, h: video.videoHeight }, { w: canvas.clientWidth, h: canvas.clientHeight }, window.devicePixelRatio || 1);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    try {
      p.paint(video, cube, onto);
    } catch {
      return hide();
    }
    canvas.style.visibility = "";
    video.style.opacity = "0";
  };
  const next = () => {
    if (!on || !follows) return;
    frame = video.requestVideoFrameCallback(() => {
      draw();
      next();
    });
  };
  const seen = ["loadeddata", "seeked", "pause"] as const;
  for (const e of seen) video.addEventListener(e, draw);
  video.addEventListener("emptied", hide);
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => video.paused && draw()) : null;
  resized?.observe(canvas);
  next();
  loadCube(url).then(
    (c) => {
      cube = c;
      draw();
    },
    () => on && hide(),
  );
  return () => {
    on = false;
    if (follows) video.cancelVideoFrameCallback(frame);
    for (const e of seen) video.removeEventListener(e, draw);
    video.removeEventListener("emptied", hide);
    resized?.disconnect();
  };
}
