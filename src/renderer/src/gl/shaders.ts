import { MAX_SPLIT_POINTS, packSplitLines, SPLIT_DIST_GLSL } from '@shared/splitGeometry'

/**
 * GLSL ES 3.00 sources for the live-view compositor.
 *
 * Texture convention: every texture stores image row 0 (the TOP of the image) at t = 0, and all
 * shaders address images with uv = (0,0) at the top-left. The vertex shader produces that uv for
 * on-screen passes; FBO passes (whose output is later sampled as a texture) use `u_fbo = true` so the
 * texel at t is written from uv = t, keeping the convention.
 */

/** Max onion layers composited at once (uniform array size). */
export const MAX_LAYERS = 32
/** Max split lines / regions supported by the stitch shader. */
export const MAX_LINES = 8
export const MAX_REGIONS = 32

/**
 * Split-line GLSL shared by the viewer (FINAL_FRAG) and the export renderer, so both stitch with the
 * exact same math. Lines are polylines packed by `packSplitLines` (shared/splitGeometry.ts): points as
 * vec4 pairs, plus each line's start index and point count. Needs `uniform float u_aspect` declared first.
 * `splitSoftSide(l, p)` = soft membership of the '+' side of line l (smoothstep over the feather, in
 * image widths), with p = (uv.x, uv.y / u_aspect).
 */
export const SPLIT_GLSL = /* glsl */ `
uniform int u_lineCount;
uniform vec4 u_pts[${MAX_SPLIT_POINTS / 2}];
uniform int u_lineStart[${MAX_LINES}];
uniform int u_lineLen[${MAX_LINES}];
uniform float u_feather[${MAX_LINES}];

vec2 splitPt(int i) {
  vec4 v = u_pts[i >> 1];
  vec2 q = (i & 1) == 0 ? v.xy : v.zw;
  return vec2(q.x, q.y / u_aspect);
}
${SPLIT_DIST_GLSL}
float splitSoftSide(int l, vec2 p) {
  float dist = splitDist(l, p);
  float f = u_feather[l];
  return f > 1e-5 ? smoothstep(-0.5 * f, 0.5 * f, dist) : (dist >= 0.0 ? 1.0 : 0.0);
}
`

/** Uploads split lines for SPLIT_GLSL (`u` resolves a uniform location of the bound program). */
export function uploadSplitLines(
  gl: WebGL2RenderingContext,
  u: (name: string) => WebGLUniformLocation | null,
  lines: readonly { points: readonly { x: number; y: number }[]; feather: number }[]
): void {
  const ls = lines.slice(0, MAX_LINES)
  gl.uniform1i(u('u_lineCount'), ls.length)
  if (!ls.length) return
  const packed = packSplitLines(ls)
  gl.uniform4fv(u('u_pts'), packed.pts)
  gl.uniform1iv(u('u_lineStart'), packed.start)
  gl.uniform1iv(u('u_lineLen'), packed.len)
  gl.uniform1fv(u('u_feather'), new Float32Array(ls.map((l) => l.feather)))
}

/**
 * Deflicker (shared/deflicker.ts): one RGB gain per stitched region (= per track image), applied as a plain
 * multiply of the sRGB-encoded colour, which is an exposure change in linear light. Shared by the viewer
 * (FINAL_FRAG `stitched`) and the export renderer so both correct identically. Gains of 1 = off.
 */
export const GAIN_GLSL = /* glsl */ `
uniform vec3 u_regionGain[${MAX_REGIONS}];
vec3 applyGain(vec3 c, vec3 gain) {
  return c * gain;
}
`

/** Uploads per-region gains for GAIN_GLSL (missing entries = 1). */
export function uploadRegionGains(
  gl: WebGL2RenderingContext,
  u: (name: string) => WebGLUniformLocation | null,
  gains: readonly (readonly number[] | null | undefined)[]
): void {
  const n = Math.max(1, Math.min(MAX_REGIONS, gains.length))
  const buf = new Float32Array(n * 3).fill(1)
  for (let i = 0; i < n; i++) {
    const g = gains[i]
    if (g) buf.set([g[0], g[1], g[2]], i * 3)
  }
  gl.uniform3fv(u('u_regionGain'), buf)
}

export const VERT = /* glsl */ `#version 300 es
uniform bool u_fbo;
out vec2 v_uv;
void main() {
  // Fullscreen triangle without vertex buffers: ids 0,1,2 -> (-1,-1), (3,-1), (-1,3).
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  v_uv = vec2(p.x * 0.5 + 0.5, u_fbo ? p.y * 0.5 + 0.5 : 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`

/**
 * Onion composite pass. Renders all onion layers into ONE image at proxy resolution. It only runs
 * when the layer set or onion settings change (never per live frame), so it can afford two passes
 * over up to MAX_LAYERS texture-array layers.
 *
 * Smart average (u_smart):
 *   1. mu = mean of all layers at this pixel.
 *   2. Each layer gets weight w_i = EPS + |c_i - mu|^2 (squared RGB distance, i.e. p = 2).
 *   3. Output = sum(w_i * c_i) / sum(w_i).
 * Where layers agree (static background) all |c_i - mu| are ~0, weights are ~EPS each and the result is
 * the plain mean = one clean copy of the background (no stacking/darkening). Where ONE layer differs
 * (actor present in 1 of 10 frames), mu moves only 1/10 of the way toward it, so that layer's distance
 * is ~9x larger than the others' and its squared weight ~81x larger: it dominates (~90%) instead of
 * being averaged down to 10%. EPS is set around JPEG noise / exposure flicker level (~0.045 per channel)
 * so tiny differences don't produce speckle.
 *
 * Tint (u_tint): weights are computed on the ORIGINAL colors, but each layer contributes a version
 * tinted toward its layer color, so tracks / frames stay distinguishable.
 *
 * Alpha output = luma of the untinted composite (lets the final pass detect "ghost differs from live"
 * even in tint mode).
 */
export const ONION_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 v_uv;
out vec4 o;
uniform sampler2DArray u_layers;
uniform int u_count;
uniform float u_slot[${MAX_LAYERS}];
uniform vec3 u_color[${MAX_LAYERS}];
uniform bool u_smart;
uniform bool u_tint;

const float EPS = 0.002;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 tinted(vec3 c, vec3 col) {
  float y = dot(c, LUMA);
  // Keep the shading (luma) but push hue toward the layer color.
  return mix(c, col * (0.15 + 1.15 * y), 0.7);
}

void main() {
  vec3 sum = vec3(0.0);
  vec3 tsum = vec3(0.0);
  for (int i = 0; i < ${MAX_LAYERS}; i++) {
    if (i >= u_count) break;
    vec3 c = texture(u_layers, vec3(v_uv, u_slot[i])).rgb;
    sum += c;
    if (u_tint) tsum += tinted(c, u_color[i]);
  }
  float n = float(max(u_count, 1));
  vec3 mu = sum / n;
  vec3 outc = u_tint ? tsum / n : mu;
  vec3 plain = mu;

  if (u_smart && u_count > 1) {
    vec3 acc = vec3(0.0);
    vec3 accPlain = vec3(0.0);
    float wsum = 0.0;
    for (int i = 0; i < ${MAX_LAYERS}; i++) {
      if (i >= u_count) break;
      vec3 c = texture(u_layers, vec3(v_uv, u_slot[i])).rgb;
      vec3 d = c - mu;
      float w = EPS + dot(d, d);
      wsum += w;
      accPlain += w * c;
      acc += w * (u_tint ? tinted(c, u_color[i]) : c);
    }
    outc = acc / wsum;
    plain = accPlain / wsum;
  }
  o = vec4(outc, dot(plain, LUMA));
}
`

/**
 * Final on-screen pass (runs per rendered frame, drawn into the letterboxed viewport).
 *
 * u_source: 0 = live texture, 1 = a single onion array layer (toggle / flip), 2 = frame array
 *           (single frame or stitched split-line composite, each region times its deflicker gain),
 *           3 = nothing (black).
 * u_onionMode (sources 0 and 2): 0 none, 1 blend, 2 tint, 3 difference.
 */
export const FINAL_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 v_uv;
out vec4 o;

uniform int u_source;
uniform sampler2D u_live;
uniform sampler2D u_onionComp;
uniform sampler2DArray u_onionArr;
uniform sampler2DArray u_frames;

uniform int u_onionMode;
uniform float u_strength;
/** Maps image uv -> onion uv when the live view is camera-zoomed (x, y, w, h). */
uniform vec4 u_crop;
uniform float u_layer;

uniform bool u_peaking;
uniform vec2 u_liveTexel;
uniform vec3 u_peakColor;
uniform float u_peakThreshold;

uniform float u_aspect;
${SPLIT_GLSL}
uniform int u_regionCount;
uniform int u_regionMask[${MAX_REGIONS}];
uniform float u_regionSlot[${MAX_REGIONS}];
${GAIN_GLSL}
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 stitched(vec2 uv) {
  if (u_lineCount == 0 || u_regionCount <= 1) return applyGain(texture(u_frames, vec3(uv, u_regionSlot[0])).rgb, u_regionGain[0]);
  // Soft side membership per line, measured in image widths (feather is a fraction of width).
  float side[${MAX_LINES}];
  vec2 p = vec2(uv.x, uv.y / u_aspect);
  for (int l = 0; l < ${MAX_LINES}; l++) {
    if (l >= u_lineCount) break;
    side[l] = splitSoftSide(l, p);
  }
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int r = 0; r < ${MAX_REGIONS}; r++) {
    if (r >= u_regionCount) break;
    float w = 1.0;
    for (int l = 0; l < ${MAX_LINES}; l++) {
      if (l >= u_lineCount) break;
      w *= ((u_regionMask[r] >> l) & 1) == 1 ? side[l] : 1.0 - side[l];
    }
    if (w > 1e-4) {
      acc += w * applyGain(texture(u_frames, vec3(uv, u_regionSlot[r])).rgb, u_regionGain[r]);
      wsum += w;
    }
  }
  return wsum > 0.0 ? acc / wsum : applyGain(texture(u_frames, vec3(uv, u_regionSlot[0])).rgb, u_regionGain[0]);
}

/** Onion composite over the base image (live view, or a captured frame with pinned onion frames). */
vec3 onionOver(vec3 c, vec2 ouv) {
  vec4 on = texture(u_onionComp, ouv);
  if (u_onionMode == 3) {
    // Difference: amplified |base - onion| over a faint luma copy of the base for orientation.
    vec3 diff = abs(c - on.rgb);
    float gain = 2.0 + 10.0 * u_strength;
    return min(diff * gain, vec3(1.0)) + vec3(0.12 * dot(c, LUMA));
  }
  // Ghost boost: where the onion differs from the base, raise its opacity a little so ghosts read.
  float diff = u_onionMode == 2
    ? abs(on.a - dot(c, LUMA)) * 1.6
    : length(on.rgb - c) * 0.577;
  float boost = smoothstep(0.05, 0.3, diff);
  float a = u_onionMode == 2
    ? u_strength * mix(0.45, 1.25, boost)   // tint: light cast on agreeing areas, strong on ghosts
    : u_strength * (1.0 + 0.3 * boost);
  return mix(c, on.rgb, clamp(a, 0.0, 0.95));
}

float lumaAt(vec2 uv) {
  return dot(textureLod(u_live, uv, 0.0).rgb, LUMA);
}

void main() {
  vec2 uv = v_uv;
  vec2 ouv = u_crop.xy + uv * u_crop.zw;
  vec3 c;
  if (u_source == 0) {
    c = texture(u_live, uv).rgb;
    if (u_onionMode != 0) c = onionOver(c, ouv);
    if (u_peaking) {
      vec2 t = u_liveTexel;
      float tl = lumaAt(uv + vec2(-t.x, -t.y)), tc = lumaAt(uv + vec2(0.0, -t.y)), tr = lumaAt(uv + vec2(t.x, -t.y));
      float ml = lumaAt(uv + vec2(-t.x, 0.0)),                                    mr = lumaAt(uv + vec2(t.x, 0.0));
      float bl = lumaAt(uv + vec2(-t.x, t.y)),  bc = lumaAt(uv + vec2(0.0, t.y)),  br = lumaAt(uv + vec2(t.x, t.y));
      float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
      float gy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);
      float mag = length(vec2(gx, gy)) * 0.25;
      float m = smoothstep(u_peakThreshold, u_peakThreshold * 1.6, mag);
      c = mix(c, u_peakColor, m * 0.9);
    }
  } else if (u_source == 1) {
    c = texture(u_onionArr, vec3(ouv, u_layer)).rgb;
  } else if (u_source == 2) {
    c = stitched(uv);
    if (u_onionMode != 0) c = onionOver(c, ouv);
  } else {
    c = vec3(0.0);
  }
  o = vec4(c, 1.0);
}
`
