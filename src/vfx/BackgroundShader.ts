export type ShaderMood = 'normal' | 'skill' | 'kabul' | 'win';

type RgbTuple = [number, number, number];

interface MoodPalette {
  palette: [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
  wave: RgbTuple;
  bg: RgbTuple;
  waveSpeed: number;
}

function toLinear(channel01: number): number {
  return channel01 <= 0.04045
    ? channel01 / 12.92
    : Math.pow((channel01 + 0.055) / 1.055, 2.4);
}

function hexToLinearRgb(hex: string): RgbTuple {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return [toLinear(r / 255), toLinear(g / 255), toLinear(b / 255)];
}

const DEFAULT_BG = hexToLinearRgb('#081511');
const DEFAULT_WAVE = hexToLinearRgb('#bcbcbc');

/**
 * Cohesive Velvet Casino Emerald Felt `lines` dither palettes matching KABUL's
 * brass gold, crimson, dark emerald felt, and ivory card aesthetics.
 */
const MOOD_PALETTES: Record<ShaderMood, MoodPalette> = {
  normal: {
    palette: [
      hexToLinearRgb('#081511'),
      hexToLinearRgb('#0f2d23'),
      hexToLinearRgb('#1c4f3d'),
      hexToLinearRgb('#32755b')
    ],
    bg: DEFAULT_BG,
    wave: DEFAULT_WAVE,
    waveSpeed: 0.005
  },
  skill: {
    palette: [
      hexToLinearRgb('#07161d'),
      hexToLinearRgb('#0f3040'),
      hexToLinearRgb('#1b556e'),
      hexToLinearRgb('#2f82a1')
    ],
    bg: DEFAULT_BG,
    wave: DEFAULT_WAVE,
    waveSpeed: 0.008
  },
  kabul: {
    palette: [
      hexToLinearRgb('#18070c'),
      hexToLinearRgb('#380e1a'),
      hexToLinearRgb('#63192c'),
      hexToLinearRgb('#942942')
    ],
    bg: DEFAULT_BG,
    wave: DEFAULT_WAVE,
    waveSpeed: 0.011
  },
  win: {
    palette: [
      hexToLinearRgb('#0a1a13'),
      hexToLinearRgb('#163827'),
      hexToLinearRgb('#2b5e3f'),
      hexToLinearRgb('#7a7033')
    ],
    bg: DEFAULT_BG,
    wave: DEFAULT_WAVE,
    waveSpeed: 0.008
  }
};

const MAX_TRAIL = 16;
const MAX_RIPPLES = 4;
const MAX_PALETTE = 8;
const INTRO_SECONDS = 1.8;
const RIPPLE_SECONDS = 1.6;

const DITHER_MODE = 4; // 'lines'
const PALETTE_COUNT = 4;
const PIXEL_SIZE = 1;
const COLOR_NUM = 4;
const WAVE_FREQUENCY = 3;
const WAVE_AMPLITUDE = 0.3;
const SCALE = 1;
const CONTRAST = 0.65;
const BRIGHTNESS = 0;
const MOUSE_EFFECT = 2; // 'ripple'
const ENABLE_MOUSE_INTERACTION = false;
const MOUSE_RADIUS = 0.1;
const MOUSE_STRENGTH = 0.1;
const TRAIL_DECAY_WEIGHT = 0.05;
const INTRO_ENABLED = false;

const VERTEX_SHADER = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const WAVE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uCell;
uniform float uTime;
uniform float uWaveSpeed;
uniform float uWaveFrequency;
uniform float uWaveAmplitude;
uniform float uScale;
uniform float uContrast;
uniform float uBrightness;
uniform int uEffect;
uniform float uRadius;
uniform float uStrength;
uniform vec3 uTrail[${MAX_TRAIL}];
uniform int uTrailCount;
uniform vec4 uRipples[${MAX_RIPPLES}];
uniform int uRippleCount;
uniform float uIntro;
uniform float uReach;
out vec4 outColor;

vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
vec2 fade(vec2 t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }

float cnoise(vec2 P) {
  vec4 Pi = floor(P.xyxy) + vec4(0.0, 0.0, 1.0, 1.0);
  vec4 Pf = fract(P.xyxy) - vec4(0.0, 0.0, 1.0, 1.0);
  Pi = mod289(Pi);
  vec4 ix = Pi.xzxz;
  vec4 iy = Pi.yyww;
  vec4 fx = Pf.xzxz;
  vec4 fy = Pf.yyww;
  vec4 i = permute(permute(ix) + iy);
  vec4 gx = fract(i * (1.0 / 41.0)) * 2.0 - 1.0;
  vec4 gy = abs(gx) - 0.5;
  vec4 tx = floor(gx + 0.5);
  gx = gx - tx;
  vec2 g00 = vec2(gx.x, gy.x);
  vec2 g10 = vec2(gx.y, gy.y);
  vec2 g01 = vec2(gx.z, gy.z);
  vec2 g11 = vec2(gx.w, gy.w);
  vec4 norm = taylorInvSqrt(vec4(dot(g00, g00), dot(g01, g01), dot(g10, g10), dot(g11, g11)));
  g00 *= norm.x;
  g01 *= norm.y;
  g10 *= norm.z;
  g11 *= norm.w;
  float n00 = dot(g00, vec2(fx.x, fy.x));
  float n10 = dot(g10, vec2(fx.y, fy.y));
  float n01 = dot(g01, vec2(fx.z, fy.z));
  float n11 = dot(g11, vec2(fx.w, fy.w));
  vec2 fadeXY = fade(Pf.xy);
  vec2 nx = mix(vec2(n00, n01), vec2(n10, n11), fadeXY.x);
  return 2.3 * mix(nx.x, nx.y, fadeXY.y);
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 1.0;
  for (int i = 0; i < 4; i++) {
    value += amp * abs(cnoise(p));
    p *= uWaveFrequency;
    amp *= uWaveAmplitude;
  }
  return value;
}

float pattern(vec2 p) {
  vec2 p2 = p - uTime * uWaveSpeed;
  return fbm(p + fbm(p2));
}

void main() {
  vec2 corner = (gl_FragCoord.xy - 0.5) * uCell;
  vec2 uv = corner / uResolution - 0.5;
  uv.x *= uResolution.x / uResolution.y;

  float touch = 0.0;
  for (int i = 0; i < ${MAX_TRAIL}; i++) {
    if (i >= uTrailCount) break;
    vec3 point = uTrail[i];
    float reach = uRadius * mix(0.55, 1.0, point.z);
    touch = max(touch, point.z * (1.0 - smoothstep(0.0, reach, length(uv - point.xy))));
  }

  vec2 warp = vec2(0.0);
  float ring = 0.0;
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    if (i >= uRippleCount) break;
    vec4 ripple = uRipples[i];
    vec2 delta = uv - ripple.xy;
    float dist = length(delta);
    float life = clamp(ripple.z / ${RIPPLE_SECONDS.toFixed(2)}, 0.0, 1.0);
    float wave = exp(-pow((dist - ripple.z * 0.9) / 0.07, 2.0)) * (1.0 - life) * (1.0 - life) * ripple.w;
    warp += (dist > 0.0001 ? delta / dist : vec2(0.0)) * wave * 0.035;
    ring += wave;
  }

  if (uEffect == 2 && touch > 0.0) {
    vec3 head = uTrail[0];
    vec2 delta = uv - head.xy;
    float dist = length(delta);
    warp += (dist > 0.0001 ? delta / dist : vec2(0.0)) * sin(dist / max(uRadius, 0.001) * 16.0 - uTime * 7.0) * 0.04 * touch * uStrength;
  }

  float f = pattern((uv + warp) / uScale);
  if (uEffect == 0) f -= 0.5 * touch * uStrength;
  if (uEffect == 1) f += 0.5 * touch * uStrength;
  f += ring * 0.55;
  f = (f - 0.5) * uContrast + 0.5 + uBrightness;
  float show = clamp((uIntro * uReach - length(uv)) / 0.45, 0.0, 1.0);
  float v = clamp(f, 0.0, 1.0) * show * show * (3.0 - 2.0 * show);
  outColor = vec4(floor(v * 255.0) / 255.0, fract(v * 255.0), 0.0, 1.0);
}`;

const DITHER_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uField;
uniform ivec2 uFieldSize;
uniform float uCellDevice;
uniform int uMode;
uniform float uColorNum;
uniform vec3 uWave;
uniform vec3 uBackground;
uniform vec3 uPalette[${MAX_PALETTE}];
uniform int uPaletteCount;
uniform float uTransparent;
out vec4 outColor;

const float bayer8[64] = float[64](
  0.0 / 64.0, 48.0 / 64.0, 12.0 / 64.0, 60.0 / 64.0, 3.0 / 64.0, 51.0 / 64.0, 15.0 / 64.0, 63.0 / 64.0,
  32.0 / 64.0, 16.0 / 64.0, 44.0 / 64.0, 28.0 / 64.0, 35.0 / 64.0, 19.0 / 64.0, 47.0 / 64.0, 31.0 / 64.0,
  8.0 / 64.0, 56.0 / 64.0, 4.0 / 64.0, 52.0 / 64.0, 11.0 / 64.0, 59.0 / 64.0, 7.0 / 64.0, 55.0 / 64.0,
  40.0 / 64.0, 24.0 / 64.0, 36.0 / 64.0, 20.0 / 64.0, 43.0 / 64.0, 27.0 / 64.0, 39.0 / 64.0, 23.0 / 64.0,
  2.0 / 64.0, 50.0 / 64.0, 14.0 / 64.0, 62.0 / 64.0, 1.0 / 64.0, 49.0 / 64.0, 13.0 / 64.0, 61.0 / 64.0,
  34.0 / 64.0, 18.0 / 64.0, 46.0 / 64.0, 30.0 / 64.0, 33.0 / 64.0, 17.0 / 64.0, 45.0 / 64.0, 29.0 / 64.0,
  10.0 / 64.0, 58.0 / 64.0, 6.0 / 64.0, 54.0 / 64.0, 9.0 / 64.0, 57.0 / 64.0, 5.0 / 64.0, 53.0 / 64.0,
  42.0 / 64.0, 26.0 / 64.0, 38.0 / 64.0, 22.0 / 64.0, 41.0 / 64.0, 25.0 / 64.0, 37.0 / 64.0, 21.0 / 64.0
);

const float bayer4[16] = float[16](
  0.0 / 16.0, 8.0 / 16.0, 2.0 / 16.0, 10.0 / 16.0,
  12.0 / 16.0, 4.0 / 16.0, 14.0 / 16.0, 6.0 / 16.0,
  3.0 / 16.0, 11.0 / 16.0, 1.0 / 16.0, 9.0 / 16.0,
  15.0 / 16.0, 7.0 / 16.0, 13.0 / 16.0, 5.0 / 16.0
);

const float bayer2[4] = float[4](0.0 / 4.0, 2.0 / 4.0, 3.0 / 4.0, 1.0 / 4.0);

float threshold(vec2 cell) {
  if (uMode == 1) {
    ivec2 c = ivec2(mod(cell, 4.0));
    return bayer4[c.y * 4 + c.x];
  }
  if (uMode == 2) {
    ivec2 c = ivec2(mod(cell, 2.0));
    return bayer2[c.y * 2 + c.x];
  }
  if (uMode == 3) {
    vec2 r = vec2(cell.x + cell.y, cell.x - cell.y) * 0.70710678 / 4.0;
    return clamp(length(fract(r) - 0.5) * 1.41421356, 0.0, 0.999);
  }
  if (uMode == 4) {
    return abs(fract(cell.y / 4.0) - 0.5) * 2.0 * 0.999;
  }
  if (uMode == 5) {
    float a = abs(fract((cell.x + cell.y) / 6.0) - 0.5) * 2.0;
    float b = abs(fract((cell.x - cell.y) / 6.0) - 0.5) * 2.0;
    return min(a, b) * 0.999;
  }
  if (uMode == 6) {
    return fract(52.9829189 * fract(dot(cell, vec2(0.06711056, 0.00583715))));
  }
  if (uMode == 7) {
    return 0.25;
  }
  ivec2 c = ivec2(mod(cell, 8.0));
  return bayer8[c.y * 8 + c.x];
}

vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
  vec4 sampleValue = texelFetch(uField, clamp(ivec2(cell), ivec2(0), uFieldSize - 1), 0);
  float f = sampleValue.r + sampleValue.g / 255.0;
  float t = threshold(cell) - 0.25;

  if (uPaletteCount > 1) {
    float n = float(uPaletteCount);
    float v = f + t / (n - 1.0);
    v = clamp(v - mix(0.2, 0.0, smoothstep(0.45, 0.8, v)), 0.0, 1.0);
    int index = int(floor(v * (n - 1.0) + 0.5));
    outColor = vec4(toSrgb(uPalette[index]), 1.0);
    return;
  }

  float levels = max(uColorNum, 1.01) - 1.0;
  if (uTransparent > 0.5) {
    float v = f + t / levels;
    v = clamp(v - mix(0.2, 0.0, smoothstep(0.45, 0.8, v)), 0.0, 1.0);
    float a = floor(v * levels + 0.5) / levels;
    outColor = vec4(toSrgb(uWave) * a, a);
    return;
  }

  float base = dot(uBackground, vec3(0.2126, 0.7152, 0.0722));
  vec3 offset = (uWave - vec3(base)) * f + t / levels;
  float luminance = dot(uBackground + offset, vec3(0.2126, 0.7152, 0.0722));
  offset -= mix(0.2, 0.0, smoothstep(0.45, 0.8, luminance));
  bool rising = dot(uWave, vec3(0.2126, 0.7152, 0.0722)) >= base;
  float lower = rising ? 0.0 : -max(uBackground.r, max(uBackground.g, uBackground.b));
  float upper = rising ? 1.0 - min(uBackground.r, min(uBackground.g, uBackground.b)) : 0.0;
  offset = floor(clamp(offset, lower, upper) * levels + 0.5) / levels;
  outColor = vec4(toSrgb(uBackground + offset), 1.0);
}`;

interface LinkedProgram {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

interface TrailPoint {
  x: number;
  y: number;
  weight: number;
}

interface RipplePoint {
  x: number;
  y: number;
  age: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function linearToSrgbByte(c: number): number {
  const clamped = clamp(c, 0, 1);
  const srgb =
    clamped <= 0.0031308
      ? clamped * 12.92
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(clamp(srgb, 0, 1) * 255);
}

/**
 * Calm ReactBits-inspired WebGL2 Bayer-dithered FBM wave backdrop with
 * pointer trails, click ripples, smooth mood shifts, and Canvas 2D fallback.
 */
export class BackgroundShader {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private waveProg: LinkedProgram | null = null;
  private ditherProg: LinkedProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private field: WebGLTexture | null = null;
  private framebuffer: WebGLFramebuffer | null = null;

  private rafId = 0;
  private lastTime = 0;
  private simTime = 0;
  private targetMood: ShaderMood = 'normal';
  private curWave: [number, number, number] = [...MOOD_PALETTES.normal.wave];
  private curBg: [number, number, number] = [...MOOD_PALETTES.normal.bg];
  private curSpeed = MOOD_PALETTES.normal.waveSpeed;

  private readonly reducedMotion: boolean;
  private readonly view = { width: 1, height: 1, ratio: 1, cell: 1, cellCss: 1, cols: 1, rows: 1 };
  private readonly pointer = { x: 0, y: 0, inside: false, set: false };
  private readonly pointerState = { hx: 0, hy: 0, presence: 0, reveal: 0 };
  private readonly trailPoints: TrailPoint[] = [];
  private readonly ripples: RipplePoint[] = [];
  private readonly trailData = new Float32Array(MAX_TRAIL * 3);
  private readonly rippleData = new Float32Array(MAX_RIPPLES * 4);
  private readonly paletteData = new Float32Array(MAX_PALETTE * 3);
  private listenersAttached = false;

  private readonly onResize = (): void => {
    this.resize();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    this.locatePointer(event.clientX, event.clientY);
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.locatePointer(event.clientX, event.clientY);
    if (!this.pointer.inside || this.reducedMotion) return;
    const [x, y] = this.toUv(this.pointer.x, this.pointer.y);
    this.ripples.push({ x, y, age: 0 });
    if (this.ripples.length > MAX_RIPPLES) {
      this.ripples.shift();
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse') {
      this.pointer.inside = false;
    }
  };

  private readonly onPointerLeave = (): void => {
    this.pointer.inside = false;
  };

  private readonly onVisibilityChange = (): void => {
    this.lastTime = 0;
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    this.pointerState.reveal = !INTRO_ENABLED || this.reducedMotion ? 1 : 0;

    MOOD_PALETTES.normal.palette.forEach((col, idx) => {
      this.paletteData[idx * 3] = col[0];
      this.paletteData[idx * 3 + 1] = col[1];
      this.paletteData[idx * 3 + 2] = col[2];
    });

    this.initContext();
    this.resize();
    this.attachListeners();
  }

  setMood(mood: ShaderMood): void {
    this.targetMood = mood;
  }

  start(): void {
    if (this.rafId) return;
    this.lastTime = performance.now();
    const tick = (now: number): void => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.lastTime = 0;
        this.rafId = requestAnimationFrame(tick);
        return;
      }
      const dt = this.lastTime ? clamp((now - this.lastTime) / 1000, 0.0005, 0.05) : 1 / 60;
      this.lastTime = now;
      this.update(dt);
      this.render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.detachListeners();
    if (this.gl) {
      if (this.waveProg) this.gl.deleteProgram(this.waveProg.program);
      if (this.ditherProg) this.gl.deleteProgram(this.ditherProg.program);
      if (this.buffer) this.gl.deleteBuffer(this.buffer);
      if (this.vao) this.gl.deleteVertexArray(this.vao);
      if (this.field) this.gl.deleteTexture(this.field);
      if (this.framebuffer) this.gl.deleteFramebuffer(this.framebuffer);
      this.waveProg = null;
      this.ditherProg = null;
    }
  }

  resize(): void {
    const cssWidth = Math.max(1, window.innerWidth || 320);
    const cssHeight = Math.max(1, window.innerHeight || 240);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.view.width = cssWidth;
    this.view.height = cssHeight;
    this.canvas.width = Math.max(1, Math.round(cssWidth * ratio));
    this.canvas.height = Math.max(1, Math.round(cssHeight * ratio));
    this.view.ratio = this.canvas.width / cssWidth;

    if (this.gl) {
      this.allocateField();
    }
    this.render();
  }

  private attachListeners(): void {
    if (this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = true;
    window.addEventListener('resize', this.onResize);
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
    window.addEventListener('pointerdown', this.onPointerDown, { passive: true });
    window.addEventListener('pointerup', this.onPointerUp, { passive: true });
    window.addEventListener('pointercancel', this.onPointerUp, { passive: true });
    document.documentElement.addEventListener('pointerleave', this.onPointerLeave);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  private detachListeners(): void {
    if (!this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = false;
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    document.documentElement.removeEventListener('pointerleave', this.onPointerLeave);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  private initContext(): void {
    try {
      const gl = this.canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'low-power'
      });
      if (!gl) {
        this.ctx2d = this.canvas.getContext('2d');
        return;
      }

      const waveProg = this.linkProgram(gl, WAVE_FRAGMENT);
      const ditherProg = this.linkProgram(gl, DITHER_FRAGMENT);
      if (!waveProg || !ditherProg) {
        this.ctx2d = this.canvas.getContext('2d');
        return;
      }

      const buffer = gl.createBuffer();
      const vao = gl.createVertexArray();
      const field = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      if (!buffer || !vao || !field || !framebuffer) {
        this.ctx2d = this.canvas.getContext('2d');
        return;
      }

      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      gl.bindTexture(gl.TEXTURE_2D, field);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      this.gl = gl;
      this.waveProg = waveProg;
      this.ditherProg = ditherProg;
      this.buffer = buffer;
      this.vao = vao;
      this.field = field;
      this.framebuffer = framebuffer;
    } catch {
      this.ctx2d = this.canvas.getContext('2d');
    }
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    gl.deleteShader(shader);
    return null;
  }

  private linkProgram(gl: WebGL2RenderingContext, fragmentSource: string): LinkedProgram | null {
    const vertex = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = this.compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    const program = gl.createProgram();
    if (!vertex || !fragment || !program) {
      if (vertex) gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
      if (program) gl.deleteProgram(program);
      return null;
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, 'aPosition');
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    const count = Number(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) || 0);
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (info) {
        uniforms[info.name.replace('[0]', '')] = gl.getUniformLocation(program, info.name);
      }
    }
    return { program, uniforms };
  }

  private allocateField(): void {
    if (!this.gl || !this.field || !this.framebuffer) return;
    const gl = this.gl;
    this.view.cell = Math.max(1, Math.round(PIXEL_SIZE * this.view.ratio));
    this.view.cellCss = this.view.cell / this.view.ratio;
    this.view.cols = Math.max(1, Math.ceil(this.canvas.width / this.view.cell));
    this.view.rows = Math.max(1, Math.ceil(this.canvas.height / this.view.cell));

    gl.bindTexture(gl.TEXTURE_2D, this.field);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      this.view.cols,
      this.view.rows,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.field, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private toUv(x: number, y: number): [number, number] {
    const aspect = this.view.width / Math.max(1, this.view.height);
    return [(x / Math.max(1, this.view.width) - 0.5) * aspect, -(y / Math.max(1, this.view.height) - 0.5)];
  }

  private locatePointer(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = clientX - rect.left;
    this.pointer.y = clientY - rect.top;
    this.pointer.inside =
      this.pointer.x >= 0 &&
      this.pointer.y >= 0 &&
      this.pointer.x <= rect.width &&
      this.pointer.y <= rect.height;

    if (this.pointer.inside && !this.pointer.set) {
      const [x, y] = this.toUv(this.pointer.x, this.pointer.y);
      this.pointerState.hx = x;
      this.pointerState.hy = y;
      this.pointer.set = true;
    }
  }

  private lerpVec3(
    cur: [number, number, number],
    target: [number, number, number],
    t: number
  ): void {
    cur[0] += (target[0] - cur[0]) * t;
    cur[1] += (target[1] - cur[1]) * t;
    cur[2] += (target[2] - cur[2]) * t;
  }

  private update(dt: number): void {
    const pal = MOOD_PALETTES[this.targetMood];
    const blend = Math.min(1, dt * 2.8);
    this.lerpVec3(this.curWave, pal.wave, blend);
    this.lerpVec3(this.curBg, pal.bg, blend);
    this.curSpeed += (pal.waveSpeed - this.curSpeed) * blend;

    for (let i = 0; i < PALETTE_COUNT; i++) {
      const target = pal.palette[i];
      if (!target) continue;
      const baseIdx = i * 3;
      this.paletteData[baseIdx] = (this.paletteData[baseIdx] ?? 0) + (target[0] - (this.paletteData[baseIdx] ?? 0)) * blend;
      this.paletteData[baseIdx + 1] = (this.paletteData[baseIdx + 1] ?? 0) + (target[1] - (this.paletteData[baseIdx + 1] ?? 0)) * blend;
      this.paletteData[baseIdx + 2] = (this.paletteData[baseIdx + 2] ?? 0) + (target[2] - (this.paletteData[baseIdx + 2] ?? 0)) * blend;
    }

    if (!this.reducedMotion) {
      this.simTime += dt;
    }

    const engaged = ENABLE_MOUSE_INTERACTION && this.pointer.inside && !this.reducedMotion;
    this.pointerState.presence +=
      ((engaged ? 1 : 0) - this.pointerState.presence) *
      (1 - Math.exp(-dt / (engaged ? 0.12 : 0.35)));

    if (this.pointer.set) {
      const [tx, ty] = this.toUv(this.pointer.x, this.pointer.y);
      const follow = 1 - Math.exp(-dt / 0.06);
      const moved = Math.hypot(tx - this.pointerState.hx, ty - this.pointerState.hy);
      this.pointerState.hx += (tx - this.pointerState.hx) * follow;
      this.pointerState.hy += (ty - this.pointerState.hy) * follow;

      const decay = Math.exp(-dt / (0.08 + TRAIL_DECAY_WEIGHT * 0.7));
      for (const point of this.trailPoints) {
        point.weight *= decay;
      }

      const head = this.trailPoints[0];
      if (!head || Math.hypot(head.x - this.pointerState.hx, head.y - this.pointerState.hy) > 0.012 || moved > 0.012) {
        this.trailPoints.unshift({
          x: this.pointerState.hx,
          y: this.pointerState.hy,
          weight: this.pointerState.presence
        });
      } else {
        head.x = this.pointerState.hx;
        head.y = this.pointerState.hy;
        head.weight = this.pointerState.presence;
      }

      while (this.trailPoints.length > MAX_TRAIL) {
        this.trailPoints.pop();
      }
      while (this.trailPoints.length > 1) {
        const last = this.trailPoints[this.trailPoints.length - 1];
        if (!last || last.weight >= 0.01) break;
        this.trailPoints.pop();
      }
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const ripple = this.ripples[i];
      if (!ripple) continue;
      ripple.age += dt;
      if (ripple.age >= RIPPLE_SECONDS) {
        this.ripples.splice(i, 1);
      }
    }

    if (!INTRO_ENABLED || this.reducedMotion) {
      this.pointerState.reveal = 1;
    } else if (this.pointerState.reveal < 1) {
      this.pointerState.reveal = Math.min(1, this.pointerState.reveal + dt / INTRO_SECONDS);
    }
  }

  private render(): void {
    if (
      this.gl &&
      this.waveProg &&
      this.ditherProg &&
      this.vao &&
      this.field &&
      this.framebuffer
    ) {
      const gl = this.gl;
      const expectedCell = Math.max(1, Math.round(PIXEL_SIZE * this.view.ratio));
      if (expectedCell !== this.view.cell) {
        this.allocateField();
      }

      let trailCount = 0;
      for (let i = 0; i < this.trailPoints.length && trailCount < MAX_TRAIL; i++) {
        const point = this.trailPoints[i];
        if (!point || point.weight <= 0.01) continue;
        this.trailData[trailCount * 3] = point.x;
        this.trailData[trailCount * 3 + 1] = point.y;
        this.trailData[trailCount * 3 + 2] = point.weight;
        trailCount++;
      }

      let rippleCount = 0;
      for (let i = this.ripples.length - 1; i >= 0 && rippleCount < MAX_RIPPLES; i--) {
        const ripple = this.ripples[i];
        if (!ripple) continue;
        this.rippleData[rippleCount * 4] = ripple.x;
        this.rippleData[rippleCount * 4 + 1] = ripple.y;
        this.rippleData[rippleCount * 4 + 2] = ripple.age;
        this.rippleData[rippleCount * 4 + 3] = 1;
        rippleCount++;
      }

      const reveal = !INTRO_ENABLED || this.reducedMotion ? 1 : this.pointerState.reveal;
      const eased = reveal * reveal * (3 - 2 * reveal);
      const aspect = this.view.width / Math.max(1, this.view.height);

      gl.bindVertexArray(this.vao);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
      gl.viewport(0, 0, this.view.cols, this.view.rows);
      gl.useProgram(this.waveProg.program);
      const w = this.waveProg.uniforms;
      gl.uniform2f(w['uResolution'] ?? null, this.canvas.width / this.view.ratio, this.canvas.height / this.view.ratio);
      gl.uniform1f(w['uCell'] ?? null, this.view.cellCss);
      gl.uniform1f(w['uTime'] ?? null, this.simTime);
      gl.uniform1f(w['uWaveSpeed'] ?? null, this.curSpeed);
      gl.uniform1f(w['uWaveFrequency'] ?? null, WAVE_FREQUENCY);
      gl.uniform1f(w['uWaveAmplitude'] ?? null, WAVE_AMPLITUDE);
      gl.uniform1f(w['uScale'] ?? null, SCALE);
      gl.uniform1f(w['uContrast'] ?? null, CONTRAST);
      gl.uniform1f(w['uBrightness'] ?? null, BRIGHTNESS);
      gl.uniform1i(w['uEffect'] ?? null, MOUSE_EFFECT);
      gl.uniform1f(w['uRadius'] ?? null, MOUSE_RADIUS);
      gl.uniform1f(w['uStrength'] ?? null, MOUSE_STRENGTH);
      gl.uniform3fv(w['uTrail'] ?? null, this.trailData);
      gl.uniform1i(w['uTrailCount'] ?? null, trailCount);
      gl.uniform4fv(w['uRipples'] ?? null, this.rippleData);
      gl.uniform1i(w['uRippleCount'] ?? null, rippleCount);
      gl.uniform1f(w['uIntro'] ?? null, eased);
      gl.uniform1f(w['uReach'] ?? null, 0.5 * Math.hypot(aspect, 1) + 0.45);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.useProgram(this.ditherProg.program);
      const d = this.ditherProg.uniforms;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.field);
      gl.uniform1i(d['uField'] ?? null, 0);
      gl.uniform2i(d['uFieldSize'] ?? null, this.view.cols, this.view.rows);
      gl.uniform1f(d['uCellDevice'] ?? null, this.view.cell);
      gl.uniform1i(d['uMode'] ?? null, DITHER_MODE);
      gl.uniform1f(d['uColorNum'] ?? null, COLOR_NUM);
      gl.uniform3fv(d['uWave'] ?? null, this.curWave);
      gl.uniform3fv(d['uBackground'] ?? null, this.curBg);
      gl.uniform1f(d['uTransparent'] ?? null, 0);
      gl.uniform3fv(d['uPalette'] ?? null, this.paletteData);
      gl.uniform1i(d['uPaletteCount'] ?? null, PALETTE_COUNT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return;
    }

    if (this.ctx2d) {
      const ctx = this.ctx2d;
      const w = this.canvas.width;
      const h = this.canvas.height;
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
      const r1 = linearToSrgbByte(this.paletteData[3] ?? this.curWave[0]);
      const g1 = linearToSrgbByte(this.paletteData[4] ?? this.curWave[1]);
      const b1 = linearToSrgbByte(this.paletteData[5] ?? this.curWave[2]);
      const r2 = linearToSrgbByte(this.paletteData[0] ?? this.curBg[0]);
      const g2 = linearToSrgbByte(this.paletteData[1] ?? this.curBg[1]);
      const b2 = linearToSrgbByte(this.paletteData[2] ?? this.curBg[2]);
      grad.addColorStop(0, `rgb(${r1},${g1},${b1})`);
      grad.addColorStop(1, `rgb(${r2},${g2},${b2})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }
  }
}
