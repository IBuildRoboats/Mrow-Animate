/**
 * Offscreen WebGL2 renderer for export. Draws one plan step at the output size and reads it back as
 * top-down RGBA bytes. Uses the same split math as the viewer (gl/shaders.ts SPLIT_GLSL, shared with
 * `stitched`): soft side membership per polyline (smoothstep over the feather on the signed distance,
 * in image widths), region weight = product.
 *
 * Each lane's image is multiplied by its deflicker gain (gl/shaders.ts GAIN_GLSL, same as the viewer).
 *
 * Modes:
 *  - 'final': the stitched picture (black where nothing exists).
 *  - 'lane':  one track's own image, alpha = its matte (see below).
 *  - 'matte': that matte as grayscale.
 *
 * Mattes are "stack-ready": with Track 1 at the bottom and each higher track over it, plain alpha-over
 * compositing rebuilds the final picture exactly: alpha_k = w_k / (w_1 + … + w_k), where w_j is how much
 * of the final pixel comes from track j.
 */
import type { PlanStep } from './plan'
import { GAIN_GLSL, MAX_LINES, MAX_REGIONS, SPLIT_GLSL, uploadRegionGains, uploadSplitLines } from '@/gl/shaders'

const SLOTS = 8

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  // v_uv.y = 0 at the framebuffer's first row, so readPixels returns the image top row first.
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

const FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 v_uv;
out vec4 o;
${Array.from({ length: SLOTS }, (_, i) => `uniform sampler2D u_t${i};`).join('\n')}
uniform int u_mode;        // 0 final, 1 lane color + alpha, 2 matte
uniform int u_target;      // lane for modes 1 / 2
uniform int u_targetSlot;  // texture slot of the lane's own image (mode 1)
uniform float u_aspect;
${SPLIT_GLSL}
uniform int u_regionCount;
uniform int u_regionMask[${MAX_REGIONS}];
uniform int u_regionSlot[${MAX_REGIONS}];
uniform int u_regionLane[${MAX_REGIONS}];
${GAIN_GLSL}
uniform vec3 u_targetGain; // deflicker gain of the lane's own image (mode 1)

vec4 tex(int s, vec2 uv) {
${Array.from({ length: SLOTS }, (_, i) => `  if (s == ${i}) return texture(u_t${i}, uv);`).join('\n')}
  return vec4(0.0);
}

void main() {
  vec2 uv = v_uv;
  float side[${MAX_LINES}];
  vec2 p = vec2(uv.x, uv.y / u_aspect);
  for (int l = 0; l < ${MAX_LINES}; l++) {
    if (l >= u_lineCount) break;
    side[l] = splitSoftSide(l, p);
  }
  vec3 acc = vec3(0.0);
  float wsum = 0.0, wTarget = 0.0, wBelow = 0.0;
  for (int r = 0; r < ${MAX_REGIONS}; r++) {
    if (r >= u_regionCount) break;
    float w = 1.0;
    for (int l = 0; l < ${MAX_LINES}; l++) {
      if (l >= u_lineCount) break;
      w *= ((u_regionMask[r] >> l) & 1) == 1 ? side[l] : 1.0 - side[l];
    }
    if (w > 1e-6) {
      if (u_mode == 0) acc += w * applyGain(tex(u_regionSlot[r], uv).rgb, u_regionGain[r]);
      wsum += w;
      if (u_regionLane[r] == u_target) wTarget += w;
      if (u_regionLane[r] <= u_target) wBelow += w;
    }
  }
  if (u_mode == 0) {
    o = vec4(wsum > 0.0 ? acc / wsum : vec3(0.0), 1.0);
    return;
  }
  float alpha = wBelow > 1e-6 ? wTarget / wBelow : 0.0;
  if (u_mode == 2) {
    o = vec4(vec3(alpha), 1.0);
    return;
  }
  o = vec4(applyGain(tex(u_targetSlot, uv).rgb, u_targetGain), alpha);
}`

export type RenderMode = 'final' | 'lane' | 'matte'

export class ExportRenderer {
  private gl: WebGL2RenderingContext
  private prog: WebGLProgram
  private loc = new Map<string, WebGLUniformLocation | null>()
  private fbo: WebGLFramebuffer
  private target: WebGLTexture
  private textures = new Map<string, WebGLTexture>()
  readonly maxSize: number

  constructor(
    readonly w: number,
    readonly h: number
  ) {
    const canvas = new OffscreenCanvas(1, 1)
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false })
    if (!gl) throw new Error('WebGL2 is not available for export')
    this.gl = gl
    this.maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number)
    if (w > this.maxSize || h > this.maxSize) throw new Error(`Export size ${w}×${h} is larger than this GPU allows (${this.maxSize}px)`)

    const sh = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('export shader: ' + gl.getShaderInfoLog(s))
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG))
    gl.bindAttribLocation(prog, 0, 'a_pos')
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('export program: ' + gl.getProgramInfoLog(prog))
    this.prog = prog
    gl.useProgram(prog)

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

    for (let i = 0; i < SLOTS; i++) gl.uniform1i(this.u(`u_t${i}`), i)

    this.target = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.target)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h)
    this.fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.target, 0)
    gl.viewport(0, 0, w, h)
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  }

  private u(name: string): WebGLUniformLocation | null {
    if (!this.loc.has(name)) this.loc.set(name, this.gl.getUniformLocation(this.prog, name))
    return this.loc.get(name)!
  }

  /** Uploads decoded images (asset id -> bitmap); textures not in `keep` are freed. */
  setImages(images: Map<string, ImageBitmap>, keep: Set<string>): void {
    const gl = this.gl
    for (const [id, tex] of this.textures)
      if (!keep.has(id)) {
        gl.deleteTexture(tex)
        this.textures.delete(id)
      }
    for (const [id, bmp] of images) {
      if (this.textures.has(id) || !keep.has(id)) continue
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      this.textures.set(id, tex)
    }
  }

  /**
   * Renders a step; returns top-down RGBA bytes (a new buffer each call). `gains` = deflicker gain of each
   * lane's image (indexed by lane; missing = 1), the same per-image multiply the viewer applies.
   */
  render(step: PlanStep, mode: RenderMode, lane = 0, gains?: readonly (readonly number[] | null | undefined)[]): Uint8Array {
    const gl = this.gl
    const slots: string[] = []
    const slotOf = (id: string | null): number => {
      if (!id) return -1
      let i = slots.indexOf(id)
      if (i < 0 && slots.length < SLOTS) i = slots.push(id) - 1
      return i
    }
    const regions = step.regions.slice(0, MAX_REGIONS)
    const regionSlots = regions.map((r) => Math.max(0, slotOf(step.lanes[r.lane])))
    const targetSlot = mode === 'lane' ? slotOf(step.lanes[lane]) : -1
    for (let i = 0; i < SLOTS; i++) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, (slots[i] && this.textures.get(slots[i])) || null)
    }
    gl.uniform1i(this.u('u_mode'), mode === 'final' ? 0 : mode === 'lane' ? 1 : 2)
    gl.uniform1i(this.u('u_target'), lane)
    gl.uniform1i(this.u('u_targetSlot'), Math.max(0, targetSlot))
    gl.uniform1f(this.u('u_aspect'), this.w / this.h)
    uploadSplitLines(gl, (name) => this.u(name), step.lines)
    gl.uniform1i(this.u('u_regionCount'), regions.length)
    if (regions.length) {
      gl.uniform1iv(this.u('u_regionMask'), regions.map((r) => r.mask))
      gl.uniform1iv(this.u('u_regionSlot'), regionSlots)
      gl.uniform1iv(this.u('u_regionLane'), regions.map((r) => r.lane))
    }
    uploadRegionGains(gl, (name) => this.u(name), regions.map((r) => gains?.[r.lane]))
    const tg = gains?.[lane] ?? [1, 1, 1]
    gl.uniform3f(this.u('u_targetGain'), tg[0], tg[1], tg[2])
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    const out = new Uint8Array(this.w * this.h * 4)
    gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, out)
    return out
  }

  dispose(): void {
    const gl = this.gl
    for (const t of this.textures.values()) gl.deleteTexture(t)
    this.textures.clear()
    gl.deleteTexture(this.target)
    gl.deleteFramebuffer(this.fbo)
    gl.deleteProgram(this.prog)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
