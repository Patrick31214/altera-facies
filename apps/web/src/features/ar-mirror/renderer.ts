import type { LayerId } from '@/features/face3d/model';
import { canonicalFaceMesh } from '../camera/mesh/canonicalFace';
import { MESH_LANDMARKS } from '../camera/faceFrame';
import type { DecodedChannel } from './png';
import type { CoverCrop } from './viewMapping';

/**
 * Raw WebGL2 renderer of the mirror: the camera frame (cover-fitted, mirrored) and, on top, the live face mesh
 * (MediaPipe topology, canonical-face UVs) textured by the installed AR layer packs. For packs with a structure id
 * map, each structure's highlight follows its activation through a 256-entry lookup texture.
 * No allocation per frame: buffers and textures are updated in place.
 */

const CAMERA_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_crop;
uniform float u_mirror;
out vec2 v_uv;
void main() {
  vec2 s = a_pos * 0.5 + 0.5;
  float sx = u_mirror > 0.5 ? 1.0 - s.x : s.x;
  v_uv = vec2(u_crop.x + sx * u_crop.z, u_crop.y + (1.0 - s.y) * u_crop.w);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const CAMERA_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_video;
out vec4 o;
void main() {
  o = vec4(texture(u_video, v_uv).rgb, 1.0);
}`;

const FACE_VS = `#version 300 es
in vec3 a_lm;
in vec2 a_uv;
uniform vec4 u_crop;
uniform float u_mirror;
uniform float u_zScale;
out vec2 v_uv;
void main() {
  vec2 p = (a_lm.xy - u_crop.xy) / u_crop.zw;
  float x = u_mirror > 0.5 ? 1.0 - p.x : p.x;
  gl_Position = vec4(x * 2.0 - 1.0, 1.0 - p.y * 2.0, clamp(a_lm.z * u_zScale, -0.99, 0.99), 1.0);
  v_uv = a_uv;
}`;

const FACE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform sampler2D u_ids;
uniform sampler2D u_lut;
uniform float u_hasIds;
uniform float u_opacity;
uniform vec3 u_highlight;
out vec4 o;
void main() {
  vec4 c = texture(u_tex, v_uv);
  float act = 0.0;
  if (u_hasIds > 0.5) {
    float id = texture(u_ids, v_uv).r * 255.0;
    act = texelFetch(u_lut, ivec2(int(id + 0.5), 0), 0).r;
  }
  vec3 rgb = mix(c.rgb, u_highlight, act * 0.55);
  float a = c.a * u_opacity * (u_hasIds > 0.5 ? (0.45 + 0.55 * act) : 1.0);
  o = vec4(rgb * a, a);
}`;

export interface PackSource {
  readonly texture: ImageBitmap;
  readonly idMap: DecodedChannel | null;
}

interface GpuPack {
  texture: WebGLTexture;
  ids: WebGLTexture | null;
}

export interface LayerDraw {
  readonly layerId: LayerId;
  readonly opacity: number;
  /** Highlight colour for active structures (0–1 RGB). */
  readonly highlight: readonly [number, number, number];
  /** Drive each structure's highlight by the activation lookup (the muscles pack). */
  readonly activation: boolean;
}

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram | null {
  const program = gl.createProgram();
  const created: WebGLShader[] = [];
  const shaders = [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const;
  for (const [type, src] of shaders) {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      console.error('mirror shader', gl.getShaderInfoLog(s));
      return null;
    }
    gl.attachShader(program, s);
    created.push(s);
  }
  gl.linkProgram(program);
  // The linked program keeps the compiled code; the shader objects are no longer needed.
  for (const s of created) {
    gl.detachShader(program, s);
    gl.deleteShader(s);
  }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    console.error('mirror program', gl.getProgramInfoLog(program));
    return null;
  }
  return program;
}

export class MirrorRenderer {
  private gl: WebGL2RenderingContext | null;
  private camera: WebGLProgram | null = null;
  private face: WebGLProgram | null = null;
  private quad: WebGLVertexArrayObject | null = null;
  private faceVao: WebGLVertexArrayObject | null = null;
  private positions: WebGLBuffer | null = null;
  private readonly buffers: WebGLBuffer[] = [];
  private video: WebGLTexture | null = null;
  private lut: WebGLTexture | null = null;
  private indexCount = 0;
  private videoW = 0;
  private videoH = 0;
  private hasVideo = false;
  private hasFace = false;
  private readonly packs = new Map<LayerId, GpuPack>();
  private readonly sources = new Map<LayerId, PackSource>();
  private lost = false;
  private readonly u: Record<string, WebGLUniformLocation | null> = {};
  private crop: CoverCrop = { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };
  private readonly lutData = new Uint8Array(256);
  private lutDirty = true;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      depth: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    if (this.gl) this.init(this.gl);
  }

  /** WebGL2 with working shaders. Without it the mirror still shows the camera, meters and callouts, but no anatomy. */
  get ok(): boolean {
    return this.gl !== null && this.camera !== null && this.face !== null && !this.lost;
  }

  private init(gl: WebGL2RenderingContext): void {
    // After a context loss every old handle is invalid; start from empty lists.
    this.buffers.length = 0;
    this.camera = compile(gl, CAMERA_VS, CAMERA_FS);
    this.face = compile(gl, FACE_VS, FACE_FS);
    if (!this.camera || !this.face) return;
    for (const [p, names] of [
      [this.camera, ['u_crop', 'u_mirror', 'u_video']],
      [
        this.face,
        ['u_crop', 'u_mirror', 'u_zScale', 'u_tex', 'u_ids', 'u_lut', 'u_hasIds', 'u_opacity', 'u_highlight'],
      ],
    ] as const) {
      for (const n of names) this.u[`${p === this.camera ? 'c' : 'f'}${n}`] = gl.getUniformLocation(p, n);
    }
    // Full-screen quad.
    this.quad = gl.createVertexArray();
    gl.bindVertexArray(this.quad);
    const quadBuffer = gl.createBuffer();
    this.buffers.push(quadBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(this.camera, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    // Face mesh: dynamic landmark positions, static UVs and triangles.
    const mesh = canonicalFaceMesh();
    this.faceVao = gl.createVertexArray();
    gl.bindVertexArray(this.faceVao);
    this.positions = gl.createBuffer();
    this.buffers.push(this.positions);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positions);
    gl.bufferData(gl.ARRAY_BUFFER, MESH_LANDMARKS * 3 * 4, gl.DYNAMIC_DRAW);
    const aLm = gl.getAttribLocation(this.face, 'a_lm');
    gl.enableVertexAttribArray(aLm);
    gl.vertexAttribPointer(aLm, 3, gl.FLOAT, false, 0, 0);
    const uvBuffer = gl.createBuffer();
    this.buffers.push(uvBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.uvs, gl.STATIC_DRAW);
    const aUv = gl.getAttribLocation(this.face, 'a_uv');
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
    const indexBuffer = gl.createBuffer();
    this.buffers.push(indexBuffer);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.triangles, gl.STATIC_DRAW);
    this.indexCount = mesh.triangles.length;
    gl.bindVertexArray(null);

    this.video = this.makeTexture(gl, gl.LINEAR, gl.LINEAR);
    this.lut = this.makeTexture(gl, gl.NEAREST, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 1, 0, gl.RED, gl.UNSIGNED_BYTE, this.lutData);
    this.lutDirty = false;
    this.videoW = 0;
    this.videoH = 0;
    this.hasVideo = false;
    this.packs.clear();
    for (const [id, source] of this.sources) this.upload(gl, id, source);
  }

  private makeTexture(gl: WebGL2RenderingContext, min: number, mag: number): WebGLTexture {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private readonly onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };

  private readonly onRestored = () => {
    this.lost = false;
    if (this.gl) this.init(this.gl);
  };

  resize(width: number, height: number): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  setCrop(crop: CoverCrop): void {
    this.crop = crop;
  }

  /** Uploads the current camera frame (call right after detection, so mesh and image belong to the same frame). */
  uploadVideo(video: HTMLVideoElement): void {
    const gl = this.gl;
    if (!gl || !this.ok || video.videoWidth === 0) return;
    gl.bindTexture(gl.TEXTURE_2D, this.video);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (video.videoWidth !== this.videoW || video.videoHeight !== this.videoH) {
      this.videoW = video.videoWidth;
      this.videoH = video.videoHeight;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
    }
    this.hasVideo = true;
  }

  /** Landmark positions of the tracked face (first 468 of x, y, z), or null when no face is tracked. */
  setLandmarks(landmarks: Float32Array | null): void {
    const gl = this.gl;
    if (!gl || !this.ok) return;
    if (!landmarks) {
      this.hasFace = false;
      return;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positions);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, landmarks, 0, MESH_LANDMARKS * 3);
    this.hasFace = true;
  }

  /** Activation (0–1) per structure index of the current id maps. */
  setStructureActivation(index: number, value: number): void {
    const v = Math.round(Math.min(1, Math.max(0, value)) * 255);
    if (this.lutData[index] !== v) {
      this.lutData[index] = v;
      this.lutDirty = true;
    }
  }

  setPack(layerId: LayerId, source: PackSource | null): void {
    if (!source) {
      this.sources.delete(layerId);
      const gpu = this.packs.get(layerId);
      if (gpu && this.gl) {
        this.gl.deleteTexture(gpu.texture);
        if (gpu.ids) this.gl.deleteTexture(gpu.ids);
      }
      this.packs.delete(layerId);
      return;
    }
    this.sources.set(layerId, source);
    if (this.gl && this.ok) this.upload(this.gl, layerId, source);
  }

  private upload(gl: WebGL2RenderingContext, layerId: LayerId, source: PackSource): void {
    const texture = this.makeTexture(gl, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    let ids: WebGLTexture | null = null;
    if (source.idMap) {
      ids = this.makeTexture(gl, gl.NEAREST, gl.NEAREST);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        source.idMap.width,
        source.idMap.height,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        source.idMap.data,
      );
    }
    this.packs.set(layerId, { texture, ids });
  }

  /** Draws one frame: the camera, then each layer on the face mesh (back to front in the given order). */
  render(layers: readonly LayerDraw[]): void {
    const gl = this.gl;
    if (!gl || !this.ok || !this.camera || !this.face) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.039, 0.043, 0.059, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.hasVideo) return;
    const { u0, v0, uSpan, vSpan } = this.crop;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.camera);
    gl.uniform4f(this.u.cu_crop ?? null, u0, v0, uSpan, vSpan);
    gl.uniform1f(this.u.cu_mirror ?? null, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.video);
    gl.uniform1i(this.u.cu_video ?? null, 0);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (!this.hasFace || layers.length === 0) {
      gl.bindVertexArray(null);
      return;
    }
    if (this.lutDirty) {
      gl.bindTexture(gl.TEXTURE_2D, this.lut);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RED, gl.UNSIGNED_BYTE, this.lutData);
      this.lutDirty = false;
    }
    gl.useProgram(this.face);
    gl.uniform4f(this.u.fu_crop ?? null, u0, v0, uSpan, vSpan);
    gl.uniform1f(this.u.fu_mirror ?? null, 1);
    gl.uniform1f(this.u.fu_zScale ?? null, 4);
    gl.uniform1i(this.u.fu_tex ?? null, 0);
    gl.uniform1i(this.u.fu_ids ?? null, 1);
    gl.uniform1i(this.u.fu_lut ?? null, 2);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.faceVao);
    for (const layer of layers) {
      const pack = this.packs.get(layer.layerId);
      if (!pack || layer.opacity <= 0) continue;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, pack.texture);
      gl.activeTexture(gl.TEXTURE1);
      const ids = layer.activation ? pack.ids : null;
      gl.bindTexture(gl.TEXTURE_2D, ids ?? pack.texture);
      gl.uniform1f(this.u.fu_hasIds ?? null, ids ? 1 : 0);
      gl.uniform1f(this.u.fu_opacity ?? null, layer.opacity);
      gl.uniform3f(this.u.fu_highlight ?? null, layer.highlight[0], layer.highlight[1], layer.highlight[2]);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  }

  /**
   * Frees every GPU resource. The context itself is kept usable: the same canvas may be attached again
   * (React re-mounts), and a canvas returns the same context object for its whole life.
   */
  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      for (const pack of this.packs.values()) {
        gl.deleteTexture(pack.texture);
        if (pack.ids) gl.deleteTexture(pack.ids);
      }
      gl.deleteTexture(this.video);
      gl.deleteTexture(this.lut);
      for (const b of this.buffers) gl.deleteBuffer(b);
      gl.deleteVertexArray(this.quad);
      gl.deleteVertexArray(this.faceVao);
      gl.deleteProgram(this.camera);
      gl.deleteProgram(this.face);
    }
    for (const source of this.sources.values()) source.texture.close();
    this.sources.clear();
    this.packs.clear();
    this.buffers.length = 0;
    this.gl = null;
  }
}
