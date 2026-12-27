/**
 * Detail on the graphics chip: less noise, sharpen, vignette and grain, drawn on a picture that has its colour. The
 * export draws the same with ffmpeg (engine/src/boothsync/detail.py): change both. Sizes are for a frame whose short
 * side is `SHORT` pixels, so a small picture here looks like the file.
 */
export const DETAIL = { SHORT: 1080, NOISE_SPREAD: 2.0, NOISE_RANGE: 0.08, SHARPEN_SPREAD: 0.8, SHARPEN_MOST: 1.5, VIGNETTE_FROM: 0.35, VIGNETTE_MOST: 0.85, GRAIN_MOST: 0.06 } as const;

/** noise, sharpen, vignette, grain: 0 to 1 each (sharpen below 0 softens) */
export type DetailAmounts = [number, number, number, number];

/** Where the picture is in the frame it is seen through (shares of the frame): what is zoomed out of it has no vignette. */
export interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const WHOLE: View = { x: 0, y: 0, w: 1, h: 1 };

/** The frame a picture is shown in. */
const FRAMES = ".tile-box, .clip-preview, .frame-box";
export function viewOf(canvas: HTMLCanvasElement): View {
  const frame = canvas.closest(FRAMES)?.getBoundingClientRect();
  const box = canvas.getBoundingClientRect();
  if (!frame?.width || !frame.height || !box.width || !box.height || !canvas.width) return WHOLE;
  const fit = getComputedStyle(canvas).objectFit === "cover" ? Math.max : Math.min;
  const k = fit(box.width / canvas.width, box.height / canvas.height);
  const [w, h] = [canvas.width * k, canvas.height * k];
  return { x: (box.x + (box.width - w) / 2 - frame.x) / frame.width, y: (box.y + (box.height - h) / 2 - frame.y) / frame.height, w: w / frame.width, h: h / frame.height };
}

const f = (n: number) => n.toFixed(6);
const HEAD = `#version 300 es
precision highp float;
uniform sampler2D from;
uniform float amount;
uniform float px; // one pixel of a ${DETAIL.SHORT} frame, in pixels of this picture
in vec2 at;
ivec2 here(sampler2D t) { return ivec2(vec2(at.x, 1.0 - at.y) * vec2(textureSize(t, 0))); }
vec3 split(vec3 c) { float y = dot(c, vec3(0.2126, 0.7152, 0.0722)); return vec3(y, (c.b - y) / 1.8556, (c.r - y) / 1.5748); }
vec3 whole(vec3 c) { return vec3(c.x + 1.5748 * c.z, c.x - 0.187324 * c.y - 0.468124 * c.z, c.x + 1.8556 * c.y); }
`;
// ffmpeg's bilateral: each way in turn, a neighbour counts less with every step of distance and of difference on the way to it.
// The colour is half as fine as the brightness in a video, so it is blended twice as far
const BLEND = (first: boolean) => `${HEAD}
${first ? "" : "uniform sampler2D top;\nuniform sampler2D under;"}
layout(location = 0) out vec4 a;
${first ? "layout(location = 1) out vec4 b;" : ""}
void main() {
  ivec2 p = here(from), last = textureSize(from, 0) - 1, way = ivec2(${first ? "1, 0" : "0, 1"});
  float spread = max(${f(DETAIL.NOISE_SPREAD)} * px, 0.05);
  vec3 step1 = exp(-1.41421356 / (spread * vec3(1.0, 2.0, 2.0)));
  vec3 reach = vec3(219.0, 224.0, 224.0) / 255.0 / max(${f(DETAIL.NOISE_RANGE)} * amount, 1e-5);
  vec3 mid = split(texelFetch(from, p, 0).rgb);
  vec3 sum = ${first ? "mid" : "texelFetch(top, p, 0).rgb"}, n = ${first ? "vec3(1.0)" : "texelFetch(under, p, 0).rgb"};
  int far = int(min(ceil(spread * 6.6), 24.0));
  for (int side = -1; side <= 1; side += 2) {
    vec3 w = vec3(0.5), was = mid;
    for (int k = 1; k <= far; k++) {
      ivec2 q = p + way * side * k;
      if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, last))) break;
      vec3 v = split(texelFetch(from, q, 0).rgb);
      w *= step1 * exp(-abs(v - was) * reach);
      ${first ? "sum += w * v; n += w;" : "sum += w * texelFetch(top, q, 0).rgb; n += w * texelFetch(under, q, 0).rgb;"}
      was = v;
    }
  }
  ${first ? "a = vec4(sum, 1.0); b = vec4(n, 1.0);" : "a = vec4(whole(sum / n), 1.0);"}
}`;
const LAST = `${HEAD}
uniform vec4 view;
uniform float vignette;
uniform float grain;
uniform float seed;
uniform bool warn;
out vec4 colour;
float roll(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
void main() {
  ivec2 p = here(from), last = textureSize(from, 0) - 1;
  vec3 c = texelFetch(from, p, 0).rgb;
  if (amount != 0.0) {
    float s = max(${f(DETAIL.SHARPEN_SPREAD)} * px, 0.05), n = 0.0, y = 0.0;
    int r = int(clamp(ceil(s * 2.5), 1.0, 5.0));
    for (int j = -r; j <= r; j++) for (int i = -r; i <= r; i++) {
      float w = exp(-float(i * i + j * j) / (2.0 * s * s));
      y += w * split(texelFetch(from, clamp(p + ivec2(i, j), ivec2(0), last), 0).rgb).x;
      n += w;
    }
    c += (split(c).x - y / n) * amount * (amount > 0.0 ? ${f(DETAIL.SHARPEN_MOST)} : 1.0);
  }
  c = clamp(c, 0.0, 1.0);
  vec2 f = view.xy + at * view.zw; // where this is in the frame
  float r = length(f * 2.0 - 1.0) / 1.41421356;
  c *= 1.0 - ${f(DETAIL.VIGNETTE_MOST)} * vignette * smoothstep(${f(DETAIL.VIGNETTE_FROM)}, 1.0, r);
  if (grain > 0.0) {
    vec2 cell = floor(gl_FragCoord.xy / max(px, 1.0)); // grains finer than a pixel here come to less
    float u = max(roll(vec3(cell, seed)), 1e-6), v = roll(vec3(cell, seed + 17.0));
    c += ${f(DETAIL.GRAIN_MOST)} * grain * min(px, 1.0) * sqrt(-2.0 * log(u)) * cos(6.2831853 * v);
  }
  colour = vec4(clamp(c, 0.0, 1.0), 1.0);
  if (warn && mod(gl_FragCoord.x + gl_FragCoord.y, 12.0) < 6.0) {
    if (min(colour.r, min(colour.g, colour.b)) > 0.995) colour.rgb = vec3(0.0);
    else if (max(colour.r, max(colour.g, colour.b)) < 0.005) colour.rgb = vec3(1.0);
  }
}`;

type Program = { it: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };

/** The passes after the colour. Its textures use units 2 to 4: the picture and its table keep 0 and 1. */
export class DetailPasses {
  private readonly across: Program;
  private readonly down: Program;
  private readonly last: Program;
  /** the coloured picture, the noise pass's two halves, and the picture without its noise */
  private readonly kept: WebGLTexture[];
  private readonly colour: WebGLFramebuffer;
  private readonly halves: WebGLFramebuffer;
  private readonly clean: WebGLFramebuffer;
  private size = "";

  constructor(private readonly gl: WebGL2RenderingContext, vertex: string) {
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) throw new Error("no detail here");
    const program = (source: string): Program => {
      const it = compile(gl, vertex, source);
      return { it, at: (name) => gl.getUniformLocation(it, name) };
    };
    this.across = program(BLEND(true));
    this.down = program(BLEND(false));
    this.last = program(LAST);
    this.kept = Array.from({ length: 4 }, () => gl.createTexture()!);
    [this.colour, this.halves, this.clean] = Array.from({ length: 3 }, () => gl.createFramebuffer()!);
  }

  /** Where the coloured picture is to be drawn, w x h. */
  into(w: number, h: number) {
    const { gl } = this;
    if (this.size !== `${w}x${h}`) {
      this.size = `${w}x${h}`;
      gl.activeTexture(gl.TEXTURE2);
      for (const t of this.kept) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
      }
      for (const [box, ...on] of [[this.colour, 0], [this.halves, 1, 2], [this.clean, 3]] as [WebGLFramebuffer, ...number[]][]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, box);
        on.forEach((k, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, this.kept[k], 0));
        gl.drawBuffers(on.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.colour);
    gl.viewport(0, 0, w, h);
  }

  private set(p: Program, from: number, px: number, amount: number) {
    const { gl } = this;
    gl.useProgram(p.it);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.kept[from]);
    gl.uniform1i(p.at("from"), 2);
    gl.uniform1f(p.at("px"), px);
    gl.uniform1f(p.at("amount"), amount);
  }

  /** The picture drawn `into`, finished onto the canvas; `y`: its lower edge there. `part`: only that share from the left. */
  onto(w: number, h: number, y: number, [noise, sharpen, vignette, grain]: DetailAmounts, view: View, warn: boolean, part = 1) {
    const { gl } = this;
    const px = Math.min(w / view.w, h / view.h) / DETAIL.SHORT;
    if (noise > 0) {
      this.set(this.across, 0, px, noise);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.halves);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.set(this.down, 0, px, noise);
      for (const [i, name] of ["top", "under"].entries()) {
        gl.activeTexture(gl.TEXTURE3 + i);
        gl.bindTexture(gl.TEXTURE_2D, this.kept[1 + i]);
        gl.uniform1i(this.down.at(name), 3 + i);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.clean);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      for (const unit of [gl.TEXTURE3, gl.TEXTURE4]) {
        gl.activeTexture(unit); // not read while it is drawn into again
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
    }
    this.set(this.last, noise > 0 ? 3 : 0, px, sharpen);
    gl.uniform4f(this.last.at("view"), view.x, view.y, view.w, view.h);
    gl.uniform1f(this.last.at("vignette"), vignette);
    gl.uniform1f(this.last.at("grain"), grain);
    gl.uniform1f(this.last.at("seed"), Math.floor(Math.random() * 997));
    gl.uniform1i(this.last.at("warn"), warn ? 1 : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, y, w, h);
    if (part < 1) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, y, Math.round(w * part), h);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
}

export function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "the colour program failed");
  return program;
}
