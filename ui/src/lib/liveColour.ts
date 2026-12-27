/**
 * Normal colour for log footage while it plays. Its previews are made as filmed, so choosing another log shows at
 * once; each frame shown goes through the camera's conversion (the same .cube the export uses) on the graphics chip,
 * onto a canvas over the video. One WebGL context does every picture on the page (browsers allow about 16).
 */
import { createContext } from "react";
import type { ColourSettings } from "../api/types";

export interface LiveColour {
  /** the address of the conversion for the recording's preview; null when that has normal colour already */
  preview: string | null;
  /** and for its own files */
  original: string | null;
}

/** recording id -> what its picture still needs; empty until the project's colour is read */
export const LiveColourContext = createContext<Record<string, LiveColour>>({});

export function liveColours(projectId: string, view: ColourSettings | null): Record<string, LiveColour> {
  const url = (rec: string, tag: string | null) => tag && `/api/projects/${encodeURIComponent(projectId)}/colour/cube/${encodeURIComponent(rec)}?${new URLSearchParams({ v: tag })}`;
  const out: Record<string, LiveColour> = {};
  for (const c of view?.cameras ?? []) for (const [rec, t] of Object.entries(c.live ?? {})) out[rec] = { preview: url(rec, t.preview), original: url(rec, t.original) };
  return out;
}

export interface Cube {
  size: number;
  rgba: Uint8Array;
}

/** What GET /colour/cube answers: the size as 4 bytes, then size³ RGBA values, red varying fastest. */
export function parseCube(buf: ArrayBuffer): Cube {
  const size = buf.byteLength >= 4 ? new DataView(buf).getUint32(0, true) : 0;
  if (size < 2 || buf.byteLength !== 4 + size ** 3 * 4) throw new Error("not a colour conversion");
  return { size, rgba: new Uint8Array(buf, 4) };
}

/** The canvas's size for a picture shown in a box: no finer than the screen or the picture, in the picture's own shape. */
export function canvasSize(video: { w: number; h: number }, box: { w: number; h: number }, dpr: number): { w: number; h: number } {
  const k = Math.min(1, Math.max((box.w * dpr) / video.w, (box.h * dpr) / video.h) || 1);
  return { w: Math.max(1, Math.round(video.w * k)), h: Math.max(1, Math.round(video.h * k)) };
}

const cubes = new Map<string, Promise<Cube>>();
/** as many conversions as are kept; choosing through every log leaves the last ones */
const KEPT = 12;

function loadCube(url: string): Promise<Cube> {
  const had = cubes.get(url);
  if (had) return had;
  const p = fetch(url).then(async (r) => {
    if (!r.ok) throw new Error(`colour ${r.status}`);
    return parseCube(await r.arrayBuffer());
  });
  cubes.set(url, p);
  p.catch(() => cubes.delete(url)); // asked for again next time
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
// half a step in from each end: a texture's first and last values sit at the middle of their cells
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D picture;
uniform sampler3D cube;
uniform float size;
in vec2 at;
out vec4 colour;
void main() {
  vec3 filmed = clamp(texture(picture, at).rgb, 0.0, 1.0);
  colour = vec4(texture(cube, (filmed * (size - 1.0) + 0.5) / size).rgb, 1.0);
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
    this.smooth(gl.TEXTURE_2D);
  }

  get lost(): boolean {
    return this.gl.isContextLost();
  }

  private smooth(target: number) {
    const { gl } = this;
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(target, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, ...(target === gl.TEXTURE_3D ? [gl.TEXTURE_WRAP_R] : [])]) gl.texParameteri(target, p, gl.CLAMP_TO_EDGE);
  }

  private use(cube: Cube) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE1);
    let t = this.textures.get(cube);
    if (!t) {
      t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, t);
      this.smooth(gl.TEXTURE_3D);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, cube.size, cube.size, cube.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, cube.rgba);
      this.textures.set(cube, t);
      while (this.textures.size > KEPT) {
        const [old, tex] = this.textures.entries().next().value!;
        gl.deleteTexture(tex);
        this.textures.delete(old);
      }
    } else gl.bindTexture(gl.TEXTURE_3D, t);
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
 * Keep `canvas` showing `video`'s picture in normal colour until the returned function is called. The video goes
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
