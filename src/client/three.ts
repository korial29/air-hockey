// The game in 3D: WebGL2, no library. Same world, same rules: only the drawing. Each scene (ice,
// sea, desert, classic) has its table: surface (painted flat by render.ts, then glossy ice, rippling
// water, matt sand), boards, the opponents' goal and its net, its obstacles and its weather. Base
// units: the rink is W × H whatever its size, world coordinates are divided by the size; x → X,
// y → Z, height → Y (see camera.ts).
import { GHOST, GOAL, H, RESPAWN, TICK_HZ, W } from '../shared/constants';
import { swirl } from '../shared/arena';
import type { Arena, Obstacle } from '../shared/types';
import { BH, BT, CAP, camera, cross, mul, norm, project, sub, unproject } from './camera';
import type { Camera, M4, V3 } from './camera';
import { rnd } from './util';

/** How far the boards' outer face goes down. */
const LOW = -45;
/** Goal cage: depth behind the goal line, height. */
const ND = 110;
const GH = 120;

const SHOW = ((RESPAWN - GHOST) * 1000) / TICK_HZ;
const BACK = (RESPAWN * 1000) / TICK_HZ;

export interface Thing3D {
  x: number;
  y: number;
  /** Drawn radius, world units. */
  r: number;
  color: string;
  alpha: number;
}

export interface Obstacle3D {
  o: Obstacle;
  /** Where it was when removed. */
  from: Obstacle;
  /** Ms since removed (-1: in play), since it came back, since the puck last hit it. */
  ms: number;
  back: number;
  age: number;
  hits: number;
  angle: number;
}

/** A genie's spell: genie and victim (world units), the share of it left, its fade-out (0 → 1). */
export interface Spell3D {
  gx: number;
  gy: number;
  vx: number;
  vy: number;
  left: number;
  fade: number;
}

export interface View3D {
  arena: Arena;
  size: number;
  now: number;
  puck?: { x: number; y: number; r: number; fast: boolean };
  paddles: Thing3D[];
  obs: Obstacle3D[];
  spells: Spell3D[];
  /** A puck let up by a vortex: where, and how far its splash is (0 → 1). */
  splash?: { x: number; y: number; q: number };
  /** The last toucher's colour: the puck's glow and trail take it. */
  tint?: string;
  /** Rings spreading where the puck hit a mallet or a board: where, how far (0 → 1), colour. */
  rings?: [x: number, y: number, q: number, color: string][];
  /** The boards lit up (a goal): how much (0 → 1), in what colour. */
  lit?: [a: number, color: string];
  /** The own target, where the own mallet lags behind it: a ring there, in its colour. */
  aim?: [x: number, y: number, color: string];
}

export interface Scene3D {
  draw(v: View3D): void;
  /** Canvas fraction (0..1, from the top left) → world units, on the plane h (base units) above the rink. */
  unproject(fx: number, fy: number, h: number, size: number): [number, number];
  /** World point (h above the rink) → canvas fraction. */
  project(x: number, y: number, h: number, size: number): [number, number];
  /** Seen from behind that team's goal. */
  side(team: number): void;
  /** Canvas size (device px), and the top of the room the table has (a fraction of the height). */
  resize(w: number, h: number, top: number): void;
  destroy(): void;
}

/** What makes a scene's table: colours (0..1), its surface, its weather. */
interface Theme {
  /** The sky, and the haze far ground fades into. */
  clear: V3;
  /** The ground the table stands on. */
  floor: V3;
  board: V3;
  cap: V3;
  plate: V3;
  post: V3;
  net: V3;
  /** Seen under a see-through surface. */
  deep: V3;
  /** Surface: opacity (1: no reflections), shininess, highlights, fresnel, ripples. */
  alpha: number;
  shine: number;
  gloss: number;
  fresnel: number;
  waves: number;
  puck: V3;
  top: V3;
  /** Particles: colour, size, count; how they move is the scene's (see weather). */
  flake: V3;
  flakeSize: number;
  flakes: number;
}

const ICE: Theme = {
  clear: [0.05, 0.09, 0.16],
  floor: [0.3, 0.4, 0.52],
  board: [0.95, 0.97, 0.99],
  cap: [0.17, 0.42, 0.69],
  plate: [0.95, 0.76, 0.19],
  post: [0.84, 0.17, 0.17],
  net: [0.95, 0.97, 1],
  deep: [0.78, 0.88, 0.95],
  alpha: 0.8,
  shine: 120,
  gloss: 0.45,
  fresnel: 0.7,
  waves: 0,
  puck: [0.06, 0.08, 0.11],
  top: [0.17, 0.21, 0.27],
  flake: [1, 1, 1],
  flakeSize: 9000,
  flakes: 60,
};

const THEMES: Record<string, Theme> = {
  ice: ICE,
  // A ship's rail and a rope net round a turquoise lagoon; the puck a gold doubloon.
  sea: {
    ...ICE,
    clear: [0.03, 0.1, 0.16],
    floor: [0.03, 0.22, 0.32],
    board: [0.48, 0.29, 0.14],
    cap: [0.66, 0.44, 0.24],
    plate: [0.85, 0.75, 0.53],
    post: [0.48, 0.29, 0.14],
    net: [0.85, 0.75, 0.53],
    deep: [0.02, 0.2, 0.3],
    alpha: 0.72,
    shine: 160,
    gloss: 0.6,
    fresnel: 0.55,
    waves: 0.18,
    puck: [0.66, 0.45, 0.08],
    top: [0.98, 0.78, 0.25],
    flakes: 0,
  },
  // Sandstone boards with a band of zellige; matt sand, blowing; the puck set with a ruby.
  desert: {
    ...ICE,
    clear: [0.16, 0.08, 0.08],
    floor: [0.5, 0.33, 0.17],
    board: [0.79, 0.57, 0.33],
    cap: [0.49, 0.31, 0.14],
    plate: [0.12, 0.31, 0.66],
    post: [0.79, 0.57, 0.33],
    net: [0.85, 0.66, 0.36],
    deep: [0.8, 0.65, 0.4],
    alpha: 1,
    shine: 20,
    gloss: 0.04,
    fresnel: 0,
    puck: [0.66, 0.45, 0.08],
    top: [0.83, 0.1, 0.2],
    flake: [1, 0.93, 0.75],
    flakeSize: 4000,
    flakes: 70,
  },
  classic: {
    ...ICE,
    clear: [0.02, 0.02, 0.05],
    floor: [0.1, 0.08, 0.16],
    board: [0.12, 0.18, 0.26],
    cap: [0.22, 0.3, 0.4],
    plate: [1, 0.8, 0.2],
    post: [1, 0.8, 0.2],
    deep: [0.05, 0.13, 0.2],
    alpha: 0.85,
    shine: 60,
    fresnel: 0.3,
    puck: [0.92, 0.94, 0.96],
    top: [1, 1, 1],
    flakes: 0,
  },
};

const VS = `#version 300 es
in vec3 p;in vec3 n;uniform mat4 V,M;uniform float Z;out vec3 wp,wn,lp;
void main(){vec4 w=M*vec4(p,1.);wp=w.xyz;lp=p;wn=mat3(transpose(inverse(M)))*n;gl_Position=V*w;gl_PointSize=min(Z/gl_Position.w,Z/2500.);}`;

// K: 0 lit, 1 surface (texture, gloss, fresnel R.x, highlights R.y, ripples R.z at time R.w),
// 2 soft disc, 3 round point, 4 flat colour, 5 soft ring.
const FS = `#version 300 es
precision highp float;in vec3 wp,wn,lp;uniform vec3 C,E;uniform vec4 R;uniform float A,S,K,F,G;uniform vec3 Q;uniform sampler2D T;out vec4 o;
float sp(vec3 N,vec3 l,vec3 v){return pow(max(dot(N,normalize(l+v)),0.),S);}
void main(){
if(K==2.){float d=length(lp.xz);o=vec4(C,A*(1.-smoothstep(0.,1.,d)));return;}
if(K==5.){float d=length(lp.xz);o=vec4(C,A*smoothstep(.6,.85,d)*(1.-smoothstep(.85,1.,d)));return;}
if(K==3.){vec2 q=gl_PointCoord-.5;if(dot(q,q)>.25)discard;o=vec4(C,A);return;}
if(K==4.){o=vec4(C,A);return;}
vec3 P=wp,N=normalize(wn);if(F>0.){P.y=-P.y;N.y=-N.y;}
if(!gl_FrontFacing&&K==0.)N=-N;
vec2 u=wp.xz/vec2(${W}.,${H}.)+.5;
if(K==1.&&R.z>0.){float t=R.w*.001;vec2 d=vec2(sin(wp.x*.013+t*1.7)+sin((wp.x+wp.z)*.021-t*1.3),cos(wp.z*.017+t*1.1)+sin((wp.z-wp.x)*.019+t*.9));N=normalize(N+R.z*vec3(d.x,0.,d.y));u+=d*.0015;}
vec3 b=K==1.?texture(T,u).rgb:C;
vec3 v=normalize(E-P),L=normalize(vec3(-.35,1.,.45));
vec3 c=b*mix(vec3(.34,.38,.48),vec3(.78,.84,.95),N.y*.5+.5)+b*max(dot(N,L),0.)*vec3(.5,.5,.47);
float s=sp(N,L,v);
for(int i=0;i<3;i++){vec3 q=vec3(float(i-1)*900.,1400.,-150.)-P;s+=sp(N,normalize(q),v)*.8;}
c+=s*(K==1.?R.y:.1)+G;
if(K==1.){float f=pow(1.-max(dot(N,v),0.),4.);c=mix(c,vec3(.88,.95,1.),f*R.x);}
o=vec4(mix(c,Q,smoothstep(4e3,15e3,length(wp-E))),A);}`;

/** Translate · yaw (about Y) · roll (about the local X) · scale. */
const trs = (x: number, y: number, z: number, sx: number, sy = sx, sz = sx, yaw = 0, roll = 0) => {
  const [c, s, cb, sb] = [Math.cos(yaw), Math.sin(yaw), Math.cos(roll), Math.sin(roll)];
  // prettier-ignore
  return new Float32Array([
    c * sx, 0, -s * sx, 0,
    s * sb * sy, cb * sy, c * sb * sy, 0,
    s * cb * sz, -sb * sz, c * cb * sz, 0,
    x, y, z, 1,
  ]);
};

/** A unit cylinder (y 0 → 1, radius 1) stretched from a to b, w wide. */
const beam = (a: V3, b: V3, w: number): M4 => {
  const d = sub(b, a);
  const u = norm(d);
  const p = norm(cross(u, Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const q = cross(p, u);
  return new Float32Array([...p.map(v => v * w), 0, ...d, 0, ...q.map(v => v * w), 0, ...a, 1]);
};

/** The same matrix reflected in the rink (y → -y). */
const mirror = (m: M4): M4 => {
  const o = m.slice();
  for (const i of [1, 5, 9, 13]) {
    o[i] = -o[i];
  }
  return o;
};

// --- Meshes: interleaved position and normal, triangles unless said otherwise. ---

type Mesh = { b: WebGLBuffer; n: number; mode: number };

/** Adds a triangle, its face normal unless normals are given. */
const tri = (out: number[], a: V3, b: V3, c: V3, na?: V3, nb?: V3, nc?: V3) => {
  const f = norm(cross(sub(b, a), sub(c, a)));
  out.push(...a, ...(na ?? f), ...b, ...(nb ?? f), ...c, ...(nc ?? f));
};

/** Cylinder of radius 1 at the bottom, rt at the top, from y 0 to 1, capped unless open. */
const cylinder = (rt = 1, n = 28, open = false) => {
  const v: number[] = [];
  for (let i = 0; i < n; i++) {
    const [a0, a1] = [i, i + 1].map(k => (k / n) * Math.PI * 2);
    const [c0, s0, c1, s1] = [Math.cos(a0), Math.sin(a0), Math.cos(a1), Math.sin(a1)];
    const n0 = norm([c0, 1 - rt, s0]);
    const n1 = norm([c1, 1 - rt, s1]);
    const b0: V3 = [c0, 0, s0];
    const b1: V3 = [c1, 0, s1];
    const t0: V3 = [c0 * rt, 1, s0 * rt];
    const t1: V3 = [c1 * rt, 1, s1 * rt];
    tri(v, b0, t0, b1, n0, n0, n1);
    tri(v, b1, t0, t1, n1, n0, n1);
    if (!open) {
      tri(v, [0, 1, 0], t1, t0, [0, 1, 0], [0, 1, 0], [0, 1, 0]);
      tri(v, [0, 0, 0], b0, b1, [0, -1, 0], [0, -1, 0], [0, -1, 0]);
    }
  }
  return v;
};

/** Unit sphere, smooth. */
const sphere = (n = 20, m = 12) => {
  const v: number[] = [];
  const at = (i: number, j: number): V3 => {
    const a = (i / n) * Math.PI * 2;
    const b = (j / m) * Math.PI;
    return [Math.cos(a) * Math.sin(b), Math.cos(b), Math.sin(a) * Math.sin(b)];
  };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
      tri(v, a, b, c, a, b, c);
      tri(v, b, d, c, b, d, c);
    }
  }
  return v;
};

/** A chunk of ice, flat-shaded: a sphere pulled about by seed i, its bottom cut flat. */
const chunk = (i: number) => {
  const v: number[] = [];
  const [n, m] = [9, 6];
  const at = (a: number, j: number): V3 => {
    const k = ((a % n) + n) % n;
    const r = j == 0 || j == m ? 1 : 0.78 + 0.34 * rnd(i * 97 + k * 13 + j);
    const b = (j / m) * Math.PI + (j && j < m ? (rnd(i * 31 + k + j * 7) - 0.5) * 0.3 : 0);
    const t = ((k + (j % 2) * 0.5) / n) * Math.PI * 2;
    return [
      Math.cos(t) * Math.sin(b) * r,
      Math.max(-0.05, Math.cos(b) * r),
      Math.sin(t) * Math.sin(b) * r,
    ];
  };
  for (let a = 0; a < n; a++) {
    for (let j = 0; j < m; j++) {
      tri(v, at(a, j), at(a + 1, j), at(a, j + 1));
      tri(v, at(a + 1, j), at(a + 1, j + 1), at(a, j + 1));
    }
  }
  return v;
};

/** Axis-aligned box from (x0, y0, z0) to (x1, y1, z1). */
const box = (
  v: number[],
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
) => {
  const p = (i: number): V3 => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  for (const [a, b, c, d] of [
    [0, 2, 1, 3],
    [4, 5, 6, 7],
    [0, 1, 4, 5],
    [2, 6, 3, 7],
    [0, 4, 2, 6],
    [1, 3, 5, 7],
  ]) {
    tri(v, p(a), p(b), p(c));
    tri(v, p(c), p(b), p(d));
  }
  return v;
};

/** Quad in the XZ plane, -1 to 1, facing up. */
// prettier-ignore
const QUAD = [
  -1, 0, -1, 0, 1, 0, -1, 0, 1, 0, 1, 0, 1, 0, -1, 0, 1, 0,
  1, 0, -1, 0, 1, 0, -1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0,
];

/** The goal cage's net, lines, left goal (the right one turns it round), from its mouth. */
const net = () => {
  const v: number[] = [];
  const l = (a: V3, b: V3) => v.push(...a, 0, 1, 0, ...b, 0, 1, 0);
  const g = GOAL / 2;
  for (let z = -g; z <= g + 1; z += GOAL / 12) {
    l([-ND, 0, z], [-ND, GH, z]);
    l([-ND, GH, z], [0, GH, z]);
  }
  for (let y = 0; y <= GH + 1; y += GH / 5) {
    l([-ND, y, -g], [-ND, y, g]);
    l([0, y, -g], [-ND, y, -g]);
    l([0, y, g], [-ND, y, g]);
  }
  for (let x = 0; x >= -ND - 1; x -= ND / 4) {
    l([x, 0, -g], [x, GH, -g]);
    l([x, 0, g], [x, GH, g]);
    l([x, GH, -g], [x, GH, g]);
  }
  return v;
};

/** '#rgb', '#rrggbb', 'hsl(…)' or any CSS colour → RGB 0..1, mixed toward white by w. */
const rgbOf = (() => {
  const memo = new Map<string, V3>();
  let ctx: CanvasRenderingContext2D | null = null;
  return (css: string, w = 0): V3 => {
    const key = css + w;
    let v = memo.get(key);
    if (!v) {
      ctx ??= document.createElement('canvas').getContext('2d');
      ctx!.fillStyle = '#000';
      ctx!.fillStyle = css;
      const n = parseInt((ctx!.fillStyle as string).slice(1), 16) || 0;
      v = [n >> 16, (n >> 8) & 255, n & 255].map(c => (c / 255) * (1 - w) + w) as V3;
      memo.set(key, v);
    }
    return v;
  };
})();

const scale = (c: V3, k: number): V3 => [c[0] * k, c[1] * k, c[2] * k];

/**
 * Mounts the 3D view on canvas; paint(arena) paints a scene's rink surface flat (markings, sheen,
 * creases), W × H base units. Null without WebGL2.
 */
export const scene = (
  canvas: HTMLCanvasElement,
  paint: (arena: string) => HTMLCanvasElement,
): Scene3D | null => {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!gl) {
    return null;
  }
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(s));
    }
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(prog, 0, 'p');
  gl.bindAttribLocation(prog, 1, 'n');
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const U = Object.fromEntries(
    'V M Z C E R A S K F G T Q'.split(' ').map(k => [k, gl.getUniformLocation(prog, k)]),
  );

  const mesh = (v: number[], mode: number = gl.TRIANGLES): Mesh => {
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    return { b, n: v.length / 6, mode };
  };
  /** A mesh whose points change every frame. */
  const dynamic = (mode: number): Mesh => ({ b: gl.createBuffer()!, n: 0, mode });
  const fill = (m: Mesh, v: Float32Array) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.b);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.DYNAMIC_DRAW);
    m.n = v.length / 6;
  };

  // The rink, its boards, the cabinet under it.
  const [w2, h2, g2] = [W / 2, H / 2, GOAL / 2];
  const boards: number[] = [];
  const caps: number[] = [];
  const plates: number[] = [];
  for (const s of [-1, 1]) {
    box(boards, -w2 - BT, LOW, s < 0 ? -h2 - BT : h2, w2 + BT, BH, s < 0 ? -h2 : h2 + BT);
    // prettier-ignore
    box(caps, -w2 - BT - 6, BH, s < 0 ? -h2 - BT - 6 : h2 - 4, w2 + BT + 6, BH + CAP, s < 0 ? -h2 + 4 : h2 + BT + 6);
    box(plates, -w2, 0, s < 0 ? -h2 : h2 - 3, w2, 14, s < 0 ? -h2 + 3 : h2);
    for (const e of [-1, 1]) {
      const [x0, x1] = s < 0 ? [-w2 - BT, -w2] : [w2, w2 + BT];
      const [z0, z1] = e < 0 ? [-h2, -g2] : [g2, h2];
      box(boards, x0, LOW, z0, x1, BH, z1);
      box(caps, x0 - 6, BH, z0, x1 + 6, BH + CAP, z1);
      const [p0, p1] = s < 0 ? [-w2, -w2 + 3] : [w2 - 3, w2];
      box(plates, p0, 0, z0, p1, 14, z1);
    }
  }
  const goals: number[][] = [[], []];
  /** Per side, the slot under the goal: through the boards and the cage (deep), or the boards only. */
  const slots: number[][][] = [
    [[], []],
    [[], []],
  ];
  for (const s of [-1, 1]) {
    const x = s * w2;
    const g = goals[(s + 1) / 2];
    for (const e of [-1, 1]) {
      box(g, x - 8, 0, e * g2 - 8, x + 8, GH, e * g2 + 8);
    }
    box(g, x - 8, GH - 16, -g2 - 8, x + 8, GH, g2 + 8);
    for (const [k, d] of [ND, BT].entries()) {
      box(slots[(s + 1) / 2][k], Math.min(x, x + s * d), -2, -g2, Math.max(x, x + s * d), 0, g2);
    }
  }
  const M = {
    boards: mesh(boards),
    caps: mesh(caps),
    plates: mesh(plates),
    goals: goals.map(g => mesh(g)),
    slots: slots.map(([deep, short]) => [mesh(deep), mesh(short)]),
    cabinet: mesh(
      box([], -w2 - BT + 10, LOW - 150, -h2 - BT + 10, w2 + BT - 10, LOW, h2 + BT - 10),
    ),
    leg: mesh(box([], -1, 0, -1, 1, 1, 1)),
    quad: mesh(QUAD),
    cyl: mesh(cylinder()),
    cone: mesh(cylinder(0.92)),
    taper: mesh(cylinder(0.8)),
    spike: mesh(cylinder(0, 16)),
    pyramid: mesh(cylinder(0, 4)),
    pin: mesh(cylinder(0.05, 12)),
    funnel: mesh(cylinder(0.12, 28, true)),
    flare: mesh(cylinder(1.25, 20, true)),
    ball: mesh(sphere()),
    net: mesh(net(), gl.LINES),
    points: dynamic(gl.POINTS),
  };
  const chunks: Mesh[] = [];
  const rock = (i: number) => (chunks[i] ??= mesh(chunk(i)));

  // Surfaces, painted once per scene; mipmapped and anisotropic: the far half is seen at a
  // grazing angle.
  const an = gl.getExtension('EXT_texture_filter_anisotropic');
  const textures = new Map<string, WebGLTexture>();
  const surface = (arena: string) => {
    let t = textures.get(arena);
    if (!t) {
      t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paint(arena));
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (an) {
        gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      }
      textures.set(arena, t);
    }
    return t;
  };

  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enable(gl.DEPTH_TEST);

  let side = 0;
  let last: [number, number, number] = [1, 1, 0];
  let cam: Camera = camera(0, 1, 1, 0);
  const resize = (w: number, h: number, top: number) => {
    last = [w, h, top];
    canvas.width = w;
    canvas.height = h;
    cam = camera(side, w, h, top);
  };

  /** Draws m with model matrix t, colour, alpha, kind, glow, shininess. */
  const put = (m: Mesh, t: M4, color: V3, a = 1, k = 0, glow = 0, shine = 40) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.b);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.uniformMatrix4fv(U.M, false, t);
    gl.uniform3fv(U.C, color);
    gl.uniform1f(U.A, a);
    gl.uniform1f(U.K, k);
    gl.uniform1f(U.G, glow);
    gl.uniform1f(U.S, shine);
    gl.drawArrays(m.mode, 0, m.n);
  };
  const I = trs(0, 0, 0, 1);

  /** A part to draw: lists of them go into the reflection, then the room. */
  type Part = [m: Mesh, t: M4, color: V3, a?: number, k?: number, glow?: number, shine?: number];
  const draws = (parts: Part[], f = (t: M4) => t, min = 0) => {
    for (const [m, t, c, a = 1, k = 0, g = 0, s = 40] of parts) {
      if (a > min) {
        put(m, f(t), c, a, k, g, s);
      }
    }
  };
  /** Parts placed by B, the same alpha and glow for all. */
  const group =
    (out: Part[], B: M4, a: number, glow: number) =>
    (m: Mesh, t: M4, c: V3, s = 30) =>
      out.push([m, mul(B, t), c, a, 0, glow, s]);

  const mallet = (out: Part[], x: number, z: number, r: number, css: string, a: number) => {
    const c = rgbOf(css);
    out.push(
      [M.cone, trs(x, 0, z, r, r * 0.26, r), c, a, 0, 0, 60],
      [M.taper, trs(x, r * 0.26, z, r * 0.92, r * 0.06, r * 0.92), rgbOf(css, 0.45), a, 0, 0, 60],
      [M.cyl, trs(x, r * 0.3, z, r * 0.34, r * 0.62, r * 0.34), scale(c, 0.6), a, 0, 0, 60],
      [M.ball, trs(x, r * 1.02, z, r * 0.44), c, a, 0, 0.04, 80],
    );
  };

  const BLACK: V3 = [0.1, 0.12, 0.16];
  const WHITE: V3 = [0.95, 0.96, 0.98];
  const ORANGE: V3 = [0.95, 0.55, 0.1];
  const GOLD: V3 = [0.95, 0.76, 0.19];

  /** A penguin sliding on its belly along +x of its yaw, roll its wobble, y off the ice. */
  // prettier-ignore
  const penguin = (out: Part[], x: number, z: number, r: number, yaw: number, roll: number, y = 0, a = 1, glow = 0) => {
    const p = group(out, trs(x, y, z, 1, 1, 1, yaw, roll), a, glow);
    p(M.ball, trs(-0.05 * r, 0.46 * r, 0, r, 0.44 * r, 0.62 * r), BLACK, 50);
    p(M.ball, trs(0.02 * r, 0.36 * r, 0, 0.95 * r, 0.36 * r, 0.56 * r), WHITE);
    p(M.ball, trs(0.9 * r, 0.6 * r, 0, 0.42 * r), BLACK, 50);
    p(M.ball, trs(1.08 * r, 0.56 * r, 0, 0.3 * r, 0.3 * r, 0.32 * r), WHITE);
    p(M.pin, beam([1.25 * r, 0.55 * r, 0], [1.57 * r, 0.55 * r, 0], 0.11 * r), ORANGE);
    for (const s of [-1, 1]) {
      p(M.ball, trs(1.12 * r, 0.76 * r, s * 0.17 * r, 0.08 * r), WHITE, 80);
      p(M.ball, trs(1.17 * r, 0.77 * r, s * 0.18 * r, 0.045 * r), BLACK, 80);
      p(M.ball, trs(0.05 * r, 0.5 * r, s * 0.6 * r, 0.55 * r, 0.08 * r, 0.2 * r, s * 0.35), BLACK);
      p(M.ball, trs(-r, 0.18 * r, s * 0.2 * r, 0.22 * r, 0.08 * r, 0.12 * r, s * 0.3), ORANGE);
    }
  };

  /** A shark swimming along +x of its yaw, half out of the water, its tail beating. */
  const shark = (
    out: Part[],
    x: number,
    z: number,
    r: number,
    yaw: number,
    now: number,
    a = 1,
    glow = 0,
  ) => {
    const beat = Math.sin(now / 120 + x * 0.01) * 0.25;
    const p = group(out, trs(x, 0, z, 1, 1, 1, yaw + beat * 0.3, 0), a, glow);
    const grey: V3 = [0.5, 0.56, 0.6];
    const fin: V3 = [0.36, 0.42, 0.47];
    p(M.ball, trs(0, -0.12 * r, 0, 1.3 * r, 0.45 * r, 0.5 * r), grey, 60);
    p(M.ball, trs(0.1 * r, -0.25 * r, 0, 1.1 * r, 0.32 * r, 0.42 * r), [0.89, 0.92, 0.94]);
    // Dorsal fin, side fins, the tail across the back.
    p(M.pin, trs(-0.1 * r, 0.2 * r, 0, 0.45 * r, 0.75 * r, 0.07 * r), fin);
    for (const s of [-1, 1]) {
      p(M.ball, trs(0.25 * r, -0.12 * r, s * 0.5 * r, 0.35 * r, 0.05 * r, 0.25 * r, s * -0.5), fin);
      p(M.ball, trs(0.95 * r, 0.06 * r, s * 0.24 * r, 0.07 * r), BLACK, 90);
    }
    p(M.ball, trs(-1.35 * r, 0.05 * r, 0, 0.3 * r, 0.45 * r, 0.05 * r, beat), fin);
  };

  /** A genie floating, its wisp of a tail down to the sand, facing the way it drifts. */
  const genie = (
    out: Part[],
    x: number,
    z: number,
    r: number,
    yaw: number,
    now: number,
    i: number,
    a = 1,
    glow = 0,
  ) => {
    const y0 = r * (0.35 + 0.08 * Math.sin(now / 400 + i));
    const p = group(out, trs(x, y0, z, 1, 1, 1, yaw, 0), a, glow + 0.12);
    const blue: V3 = [0.25, 0.56, 0.9];
    p(M.pin, trs(0, 0.9 * r, 0, 0.48 * r, -0.95 * r, 0.48 * r), scale(blue, 0.85), 60);
    p(M.ball, trs(0, 1.15 * r, 0, 0.52 * r, 0.42 * r, 0.42 * r), blue, 60);
    p(M.ball, trs(0.04 * r, 1.65 * r, 0, 0.3 * r), [0.36, 0.66, 0.96], 60);
    p(M.ball, trs(0, 1.88 * r, 0, 0.34 * r, 0.2 * r, 0.34 * r), GOLD, 90);
    p(M.ball, trs(0.3 * r, 1.9 * r, 0, 0.07 * r), [0.83, 0.1, 0.2], 90);
    // Arms folded across the chest, gold bands at the wrists.
    p(M.ball, trs(0.28 * r, 1.22 * r, 0, 0.14 * r, 0.12 * r, 0.5 * r), scale(blue, 0.8), 60);
    for (const s of [-1, 1]) {
      p(M.ball, trs(0.3 * r, 1.22 * r, s * 0.38 * r, 0.12 * r), GOLD, 90);
    }
  };

  const berg = (
    out: Part[],
    i: number,
    x: number,
    z: number,
    r: number,
    hits: number,
    a: number,
    glow: number,
    s = 1,
  ) => {
    const k = s * (1 - hits * 0.07);
    out.push([
      rock(i),
      trs(x, 0, z, r * k, r * 0.95 * k, r * k, i * 1.7),
      [0.86 - hits * 0.12, 0.95 - hits * 0.06, 1],
      a,
      0,
      glow + 0.06,
      70,
    ]);
  };

  /**
   * A vortex: a funnel down into the water (drawn under it, deep), foam turning round its rim and
   * spiralling in, the way it spins the puck (d).
   */
  const vortex = (
    deep: Part[],
    over: Part[],
    x: number,
    z: number,
    r: number,
    d: number,
    now: number,
    a: number,
    glow: number,
    s = 1,
  ) => {
    deep.push([
      M.funnel,
      trs(x, 0, z, r * s, -r * 1.6 * s, r * s),
      [0.02, 0.18, 0.26],
      a,
      0,
      glow,
      40,
    ]);
    over.push([M.quad, trs(x, 1, z, r * s), [0.01, 0.12, 0.2], 0.55 * a, 2]);
    for (let j = 0; j < 14; j++) {
      const k = j / 14;
      const t = -d * now * 0.004 + k * Math.PI * 2;
      const rr = r * s * (0.95 - 0.55 * ((k * 3) % 1));
      over.push([
        M.ball,
        trs(
          x + Math.cos(t) * rr,
          2,
          z + Math.sin(t) * rr,
          r * s * (0.1 - 0.04 * ((k * 3) % 1)),
          4,
          r * 0.07 * s,
        ),
        WHITE,
        0.85 * a,
        0,
        0.2,
        30,
      ]);
    }
  };

  /** A whirlwind of sand: bands widening as they rise, each turning and swaying, dust round it. */
  const whirlwind = (
    over: Part[],
    x: number,
    z: number,
    r: number,
    d: number,
    now: number,
    i: number,
    a: number,
    glow: number,
    s = 1,
  ) => {
    const sand: V3 = [0.86, 0.68, 0.42];
    for (let j = 0; j < 7; j++) {
      const sway = Math.sin(now / 300 + j * 0.8 + i) * r * 0.08 * j;
      const rr = r * s * (0.32 + 0.085 * j);
      over.push([
        M.flare,
        trs(x + sway, j * r * 0.4 * s, z, rr, r * 0.38 * s, rr, -d * now * 0.006 * (1 + j * 0.2)),
        scale(sand, 1 - j * 0.04),
        0.4 * a,
        0,
        glow,
        10,
      ]);
    }
    for (let j = 0; j < 12; j++) {
      const t = -d * now * 0.005 + j * 0.52;
      const h = ((now / 900 + j / 12) % 1) * r * 2.8 * s;
      const rr = r * s * (0.45 + (0.6 * h) / (r * 2.8 * s));
      over.push([
        M.ball,
        trs(x + Math.cos(t) * rr, h, z + Math.sin(t) * rr, r * 0.06),
        sand,
        0.8 * a,
        0,
        glow,
        10,
      ]);
    }
  };

  // The room round the table, its scene's: what stands on the ground (FLOOR), all round, out of
  // the table's way, the far ones the tallest. Built once per scene, from the same shapes.
  const FLOOR = -900;
  const GREEN: V3 = [0.1, 0.34, 0.2];
  const WOOD: V3 = [0.36, 0.22, 0.12];
  const SAND: V3 = [0.8, 0.62, 0.36];
  /** A palm: its trunk leaning, its leaves drooping round the top. */
  const palm = (out: Part[], x: number, y: number, z: number, s: number, i: number) => {
    const top: V3 = [x + 150 * s, y + 900 * s, z + 60 * s];
    out.push([M.cyl, beam([x, y, z], top, 28 * s), WOOD]);
    for (let j = 0; j < 6; j++) {
      const a = j + i;
      // prettier-ignore
      out.push([M.ball, trs(top[0] + Math.cos(a) * 200 * s, top[1] - 40 * s, top[2] - Math.sin(a) * 200 * s, 260 * s, 30 * s, 70 * s, a, -0.35), GREEN, 1, 0, 0, 20]);
    }
  };
  type Prop = (out: Part[], x: number, z: number, s: number, i: number, yaw: number) => void;
  const pine: Prop = (out, x, z, s) => {
    out.push([M.cyl, trs(x, FLOOR, z, 40 * s, 300 * s, 40 * s), WOOD]);
    for (let j = 0; j < 3; j++) {
      const r = (360 - 90 * j) * s;
      out.push(
        [M.spike, trs(x, FLOOR + (250 + 260 * j) * s, z, r, 520 * s, r), [0.07, 0.25, 0.2]],
        [M.spike, trs(x, FLOOR + (560 + 260 * j) * s, z, r * 0.42, 210 * s, r * 0.42), WHITE],
      );
    }
  };
  const peak: Prop = (out, x, z, s, i) => {
    const [r, h] = [1500 * s, (2000 + 900 * rnd(i)) * s];
    out.push(
      [M.spike, trs(x, FLOOR, z, r, h, r, i), [0.28, 0.34, 0.45]],
      [M.spike, trs(x, FLOOR + h * 0.6, z, r * 0.4, h * 0.4, r * 0.4, i), WHITE],
    );
  };
  const igloo: Prop = (out, x, z, s, _, yaw) => {
    out.push(
      [M.ball, trs(x, FLOOR, z, 300 * s, 240 * s, 300 * s), [0.86, 0.92, 0.98], 1, 0, 0, 60],
      // Its door, facing the table.
      [
        M.ball,
        mul(trs(x, FLOOR, z, 1, 1, 1, yaw), trs(290 * s, 0, 0, 60 * s, 130 * s, 90 * s)),
        [0.05, 0.08, 0.14],
      ],
    );
  };
  const floe: Prop = (out, x, z, s, i) => {
    out.push([
      rock(i % 7),
      trs(x, FLOOR, z, 260 * s, 160 * s, 260 * s, i),
      [0.72, 0.86, 0.96],
      1,
      0,
      0.06,
      70,
    ]);
  };
  const isle: Prop = (out, x, z, s, i) => {
    out.push([M.ball, trs(x, FLOOR - 40 * s, z, 520 * s, 140 * s, 420 * s, i), SAND, 1, 0, 0, 10]);
    palm(out, x, FLOOR + 60 * s, z, s, i);
  };
  const boat: Prop = (out, x, z, s, _, yaw) => {
    const B = trs(x, FLOOR, z, 1, 1, 1, yaw + 1.2);
    for (const [m, t, c] of [
      [M.ball, trs(0, 0, 0, 380 * s, 110 * s, 130 * s), WOOD],
      [M.pin, trs(0, 40 * s, 0, 18 * s, 820 * s, 18 * s), WOOD],
      [M.spike, trs(-90 * s, 120 * s, 0, 260 * s, 640 * s, 12 * s), [0.95, 0.92, 0.84]],
    ] as [Mesh, M4, V3][]) {
      out.push([m, mul(B, t), c]);
    }
  };
  const buoy: Prop = (out, x, z, s) => {
    out.push(
      [M.cyl, trs(x, FLOOR - 20, z, 60 * s, 160 * s, 60 * s), [0.85, 0.15, 0.12], 1, 0, 0, 60],
      [M.ball, trs(x, FLOOR + 170 * s, z, 40 * s), [0.95, 0.85, 0.3], 1, 0, 0.6],
    );
  };
  const dune: Prop = (out, x, z, s, i) => {
    out.push([
      M.ball,
      trs(x, FLOOR - 150 * s, z, 1100 * s, 420 * s, 650 * s, i),
      scale(SAND, 0.62 + 0.15 * rnd(i)),
      1,
      0,
      0,
      10,
    ]);
  };
  const pyramid: Prop = (out, x, z, s, i) => {
    out.push([
      M.pyramid,
      trs(x, FLOOR, z, 1600 * s, 1500 * s, 1600 * s, 0.8 + i * 0.1),
      [0.78, 0.6, 0.36],
      1,
      0,
      0,
      10,
    ]);
  };
  const cactus: Prop = (out, x, z, s, i, yaw) => {
    const c: V3 = [0.2, 0.45, 0.22];
    const B = trs(x, FLOOR, z, s, s, s, yaw);
    for (const t of [
      trs(0, 0, 0, 55, 620, 55),
      trs(0, 620, 0, 55),
      beam([0, 260, 0], [140, 300, 0], 35),
      trs(140, 280, 0, 35, 220 + 80 * rnd(i), 35),
      beam([0, 360, 0], [-120, 380, 0], 32),
      trs(-120, 370, 0, 32, 160, 32),
    ]) {
      out.push([M.cyl, mul(B, t), c, 1, 0, 0, 20]);
    }
    out.push([M.ball, mul(B, trs(0, 620, 0, 55)), c, 1, 0, 0, 20]);
  };
  const oasis: Prop = (out, x, z, s, i) => {
    out.push([M.cyl, trs(x, FLOOR, z, 700 * s, 6, 480 * s), [0.1, 0.45, 0.55], 1, 0, 0.05, 120]);
    for (let j = 0; j < 3; j++) {
      const a = j * 2.1 + i;
      palm(out, x + Math.cos(a) * 760 * s, FLOOR, z + Math.sin(a) * 520 * s, s, i + j);
    }
  };
  const NEON: V3[] = [
    [1, 0.2, 0.6],
    [0.2, 0.85, 1],
    [1, 0.85, 0.2],
    [0.5, 1, 0.3],
  ];
  const cabinet: Prop = (out, x, z, s, i, yaw) => {
    const B = trs(x, FLOOR, z, s, s, s, yaw);
    const n = NEON[i % 4];
    for (const [t, c, g] of [
      [trs(0, 0, 0, 170, 1250, 210), [0.12, 0.1, 0.2], 0],
      [trs(175, 620, 0, 8, 260, 170), scale(n, 0.6), 0.2],
      [trs(170, 1050, 0, 12, 110, 200), n, 0.3],
      [trs(230, 470, 0, 90, 40, 190), [0.2, 0.18, 0.3], 0],
    ] as [M4, V3, number][]) {
      out.push([M.leg, mul(B, t), c, 1, 0, g, 30]);
    }
  };
  const neon: Prop = (out, x, z, s, i) => {
    out.push([M.cyl, trs(x, FLOOR, z, 35 * s, 1500 * s, 35 * s), NEON[i % 4], 1, 0, 0.3, 10]);
  };
  /** Per scene: what, how many, how far from the centre (an ellipse round the table), how big. */
  const ROOMS: Record<string, [Prop, number, number, number, number][]> = {
    ice: [
      [pine, 44, 1800, 7000, 0.8],
      [igloo, 6, 1900, 4500, 0.8],
      [floe, 12, 1700, 5000, 0.7],
      [peak, 14, 7000, 12000, 1.6],
    ],
    sea: [
      [isle, 22, 2000, 10000, 0.9],
      [boat, 14, 2000, 8000, 0.8],
      [buoy, 16, 1700, 4500, 0.7],
    ],
    desert: [
      [dune, 22, 2200, 11000, 1.2],
      [pyramid, 5, 6500, 11000, 1.5],
      [cactus, 26, 1800, 6000, 0.8],
      [oasis, 3, 2600, 6000, 0.8],
    ],
    classic: [
      [cabinet, 26, 1900, 5500, 0.7],
      [neon, 16, 2800, 7000, 0.6],
    ],
  };
  const rooms = new Map<string, Part[]>();
  const room = (arena: string) => {
    let out = rooms.get(arena);
    if (!out) {
      out = [];
      let k = 0;
      for (const [prop, n, r0, r1, size] of ROOMS[arena] ?? ROOMS.classic) {
        for (let i = 0; i < n; i++, k++) {
          const a = rnd(k * 3 + 7) * 6.28;
          const r = r0 + (r1 - r0) * rnd(k * 3 + 8);
          // Across, the table is narrower: the ring hugs it there. An aisle stays clear behind
          // each goal, under the round line.
          const [x, z] = [Math.cos(a) * r * 1.35, Math.sin(a) * r * 0.85];
          if (Math.abs(z) < h2 + 450) {
            continue;
          }
          prop(out, x, z, size * (0.7 + 0.5 * rnd(k * 3 + 9)), k, Math.atan2(z, -x));
        }
      }
      rooms.set(arena, out);
    }
    return out;
  };

  /** Recent puck positions, for a trail on fast shots. */
  const trail: number[] = [];
  const pts = new Float32Array(100 * 6);

  /** The scene's weather: snow drifting down on the ice, sand blowing over the desert. */
  const weather = (arena: string, th: Theme, now: number) => {
    const n = th.flakes;
    for (let i = 0; i < n; i++) {
      const sand = arena == 'desert';
      const x = sand
        ? ((rnd(i + 6100) * (W + 400) + now * (0.25 + rnd(i + 6200) * 0.3)) % (W + 400)) - w2 - 200
        : ((rnd(i + 300) * W + Math.sin(now / 1500 + i) * 40 + W) % W) - w2;
      const y = sand
        ? 10 + rnd(i + 6300) * 160 + Math.sin(now / 500 + i) * 20
        : 20 + 900 - ((now * (0.05 + rnd(i + 400) * 0.08) + rnd(i + 350) * 900) % 900);
      pts.set([x, y, rnd(i + 500) * H - h2, 0, 1, 0], i * 6);
    }
    fill(M.points, pts.subarray(0, n * 6));
    gl.uniform1f(U.Z, th.flakeSize * (canvas.height / 1000));
    put(M.points, I, th.flake, 0.85, 3);
    gl.uniform1f(U.Z, 0);
  };

  const draw = (v: View3D) => {
    const { size: z, now, arena } = v;
    const th = THEMES[arena] ?? ICE;
    const X = (x: number) => x / z - w2;
    const Z = (y: number) => y / z - h2;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...th.clear, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(U.V, false, cam.VP);
    gl.uniform3fv(U.E, cam.eye);
    gl.uniform4f(U.R, th.fresnel, th.gloss, th.waves, now);
    gl.uniform3fv(U.Q, th.clear);
    gl.uniform1f(U.F, 0);
    gl.uniform1f(U.Z, 0);
    gl.disable(gl.BLEND);
    gl.depthMask(true);

    // What stands on the rink (reflected, then for real); what lies under a see-through surface
    // (deep: the surface goes over it); what is see-through (drawn last, no depth written).
    // A goal lights the boards up in its colour, fading.
    const [la, lc] = v.lit ?? [0, ''];
    const lit = (c: V3): V3 =>
      la > 0 ? (rgbOf(lc).map((k, i) => c[i] + (k - c[i]) * la) as V3) : c;
    const solid: Part[] = [
      [M.boards, I, lit(th.board), 1, 0, 0, 30],
      [M.caps, I, lit(th.cap), 1, 0, la * 0.5, 60],
      [M.plates, I, th.plate, 1, 0, 0, 30],
      // The opponents' goal only: the own one would stand in the player's face.
      [M.goals[1 - side], I, th.post, 1, 0, 0, 60],
    ];
    const deep: Part[] = [];
    const ghosts: Part[] = [];
    const blobs: [x: number, z: number, r: number, a: number][] = [];

    /** One obstacle, at (x, z) base units, radius r; alpha a, glow, scale s. */
    const obstacle = (
      o: Obstacle,
      n: number,
      x: number,
      zz: number,
      r: number,
      a: number,
      glow: number,
      s: number,
      hits = 0,
      out = solid,
    ) => {
      const yaw = -Math.atan2(o.vy, o.vx);
      const d = swirl(o, z);
      const parts: Part[] = [];
      if (o.kind == 'iceberg') {
        berg(parts, n, x, zz, r, hits, a, glow, s);
      } else if (o.kind == 'penguin') {
        penguin(parts, x, zz, r * s, yaw, Math.sin(now / 90 + n) * 0.12, 0, a, glow);
      } else if (o.kind == 'shark') {
        shark(parts, x, zz, r * s, yaw, now, a, glow);
      } else if (o.kind == 'genie') {
        genie(parts, x, zz, r * s, yaw, now, n, a, glow);
      } else if (o.kind == 'vortex') {
        vortex(deep, ghosts, x, zz, r, d, now, a, glow, s);
      } else {
        whirlwind(ghosts, x, zz, r, d, now, n, a, glow, s);
      }
      // Sharks swim under the surface: the water goes over what lies below it.
      (o.kind == 'shark' ? deep : a < 1 ? ghosts : out).push(...parts);
    };

    v.obs.forEach(({ o, from, ms, back, age, hits, angle }, n) => {
      const r = o.r / z;
      const fixed = ['iceberg', 'vortex', 'whirlwind'].includes(o.kind);
      if (ms >= 0 && ms < SHOW) {
        const q = ms / (fixed ? 800 : 1000);
        if (q >= 1) {
          return;
        }
        if (o.kind == 'iceberg') {
          // Shattered: shards flying off and falling, fading.
          for (let j = 0; j < 9; j++) {
            const b = (j / 9) * 6.28 + rnd(n * 9 + j);
            const d = r * (0.4 + q * (1.5 + rnd(j + 40)));
            const y = Math.max(0, r * (0.4 + 2.2 * q - 3.2 * q * q));
            // prettier-ignore
            ghosts.push([rock((n + j) % 7), trs(X(from.x) + Math.cos(b) * d, y, Z(from.y) + Math.sin(b) * d, (from.r / z) * 0.32 * (1 - q * 0.4), undefined, undefined, b + q * 6, q * 5), [0.86, 0.95, 1], 1 - q * q, 0, 0.1, 70]);
          }
        } else if (fixed) {
          // A vortex closes in foam, a whirlwind dies down.
          obstacle(from, n, X(from.x), Z(from.y), from.r / z, 1 - q, 0.2, 1 - q * 0.8);
        } else {
          // Shot out: the penguin tumbles away in the puck's direction, up and off.
          const parts: Part[] = [];
          // prettier-ignore
          penguin(parts, X(from.x) + Math.cos(angle) * q * 900, Z(from.y) + Math.sin(angle) * q * 900, from.r / z, -angle, q * 14, 700 * q * (1.2 - q), 1 - q * q, 0.15);
          ghosts.push(...parts);
        }
        return;
      }
      const ghost = ms >= 0;
      // Back in play: it pops in. A ghost beats faster and faster before it is back.
      const q = back / 300;
      const pop = ghost || q >= 1 ? 1 : 0.85 + 0.15 * q + 0.2 * Math.sin(q * 3.14);
      const p = (ms - SHOW) / (BACK - SHOW);
      const a = ghost ? 0.25 + 0.3 * (1 - ((3 * p * (1 + p)) % 1)) ** 3 : 1;
      const flash = ghost ? 0 : Math.max(0, 1 - age / (fixed ? 400 : 800)) * 0.5;
      obstacle(o, n, X(o.x), Z(o.y), r, a, flash, pop, ghost ? 0 : hits);
      if (!ghost && o.kind != 'vortex' && o.kind != 'shark') {
        blobs.push([X(o.x), Z(o.y), r * 1.3, o.kind == 'whirlwind' ? 0.45 : 0.3]);
      }
    });

    if (v.puck) {
      const { x, y, r, fast } = v.puck;
      const pr = r / z;
      if (pr > 0) {
        solid.push(
          [M.cyl, trs(X(x), 0, Z(y), pr, pr * 0.6, pr), th.puck, 1, 0, 0, 90],
          [M.cyl, trs(X(x), pr * 0.6, Z(y), pr * 0.72, 0.5, pr * 0.72), th.top, 1, 0, 0, 90],
        );
        blobs.push([X(x), Z(y), pr * 1.5, 0.45]);
      }
      // A jump (a serve, a new rink size) starts the trail again: it never spans the room.
      const [tx, tz] = [X(x), Z(y)];
      const n = trail.length;
      const off = !fast || Math.abs(tx) > w2 + 60 || Math.abs(tz) > h2;
      if (off || (n && Math.hypot(trail[n - 2] - tx, trail[n - 1] - tz) > 200)) {
        trail.length = 0;
      }
      trail.push(tx, tz);
      if (trail.length > 24) {
        trail.splice(0, 2);
      }
    }
    for (const p of v.paddles) {
      const r = p.r / z;
      mallet(p.alpha < 1 ? ghosts : solid, X(p.x), Z(p.y), r, p.color, p.alpha);
      blobs.push([X(p.x), Z(p.y), r * 1.35, 0.4 * p.alpha]);
    }

    // Genie spells: a bolt from the genie to its victim, flickering; stars turning over the
    // victim, a ring round it draining as the spell runs out.
    for (const { gx, gy, vx, vy, left, fade } of v.spells) {
      const a = 1 - fade;
      const [x0, z0, x1, z1] = [X(gx), Z(gy), X(vx), Z(vy)];
      let prev: V3 = [x0, 110, z0];
      const k = Math.floor(now / 70);
      for (let j = 1; j <= 8; j++) {
        const f = j / 8;
        const wob = j < 8 ? (rnd(k * 9 + j) - 0.5) * 70 : 0;
        const next: V3 = [
          x0 + (x1 - x0) * f + wob,
          110 - 50 * f + wob * 0.4,
          z0 + (z1 - z0) * f - wob,
        ];
        ghosts.push([M.cyl, beam(prev, next, 5), [1, 0.92, 0.4], a, 0, 1, 10]);
        prev = next;
      }
      for (let j = 0; j < 3; j++) {
        const t = now / 250 + (j * Math.PI * 2) / 3;
        ghosts.push([
          M.ball,
          trs(x1 + Math.cos(t) * 45, 110, z1 + Math.sin(t) * 45, 10),
          [1, 0.85, 0.3],
          1,
          0,
          0.8,
          10,
        ]);
      }
      const segs = Math.ceil(24 * left);
      for (let j = 0; j < segs; j++) {
        const t = (j / 24) * Math.PI * 2;
        ghosts.push([
          M.ball,
          trs(x1 + Math.cos(t) * 70, 4, z1 + Math.sin(t) * 70, 6),
          [1, 0.85, 0.3],
          0.9,
          0,
          0.7,
          10,
        ]);
      }
    }

    // The room: the ground and what stands on it, the table's shadow, legs, the goal slots.
    put(M.quad, trs(0, FLOOR, 0, 30000), th.floor, 1, 0, 0, 10);
    draws(room(arena));
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    put(M.quad, trs(0, FLOOR + 2, 0, w2 * 1.3, 1, h2 * 1.8), [0, 0, 0], 0.5, 2);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        put(
          M.leg,
          trs(sx * (w2 - 120), FLOOR, sz * (h2 - 60), 45, LOW - 160 - FLOOR, 45),
          scale(th.clear, 2),
        );
      }
    }
    put(M.slots[1 - side][0], I, scale(th.deep, 0.55), 1, 0, 0, 20);
    put(M.slots[side][1], I, [0.08, 0.12, 0.18], 1, 0, 0, 5);
    // The colour deep down, then what lies under the surface: reflections, what swims; the
    // surface over them. It keeps no depth, so what lies deeper than it still shows.
    gl.depthMask(false);
    put(M.quad, trs(0, LOW, 0, w2, 1, h2), th.deep, 1, 4);
    gl.depthMask(true);
    if (th.alpha < 1) {
      gl.uniform1f(U.F, 1);
      draws([...solid, ...ghosts], mirror, 0.5);
      gl.uniform1f(U.F, 0);
    }
    draws(deep);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, surface(arena));
    gl.uniform1i(U.T, 0);
    put(M.quad, trs(0, 0, 0, w2, 1, h2), [1, 1, 1], th.alpha, 1, 0, th.shine);
    gl.disable(gl.BLEND);
    put(M.cabinet, I, scale(th.board, 0.3), 1, 0, 0, 30);
    draws(solid);

    // Soft shadows, then the see-through things, the net, the puck's glow, the splash, the weather.
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    for (const [x, zz, r, a] of blobs) {
      put(M.quad, trs(x + r * 0.12, 0.5, zz - r * 0.1, r), [0.05, 0.1, 0.2], a, 2);
    }
    draws(ghosts);
    put(M.net, trs(side ? -w2 : w2, 0, 0, 1, 1, 1, side ? 0 : Math.PI), th.net, 0.55, 4);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    if (v.puck && v.puck.r > 0) {
      const { x, y, r } = v.puck;
      const b = 0.5 + 0.5 * Math.sin(now / 400);
      // In the last toucher's colour: a light under it, brighter on a fast shot, and its trail.
      const tint = v.tint ? rgbOf(v.tint, 0.2) : undefined;
      const glow = v.puck.fast ? 0.75 : 0.25 + 0.35 * b;
      put(
        M.quad,
        trs(X(x), 1, Z(y), (r / z) * (v.puck.fast ? 4.5 : 3.2)),
        tint ?? [1, 0.8, 0.2],
        glow,
        2,
      );
      for (let i = 0; i < trail.length - 2; i += 2) {
        const q = i / trail.length;
        put(
          M.quad,
          trs(trail[i], 0.8, trail[i + 1], (r / z) * (0.5 + q)),
          tint ?? [0.16, 0.6, 0.96],
          q * 0.5,
          2,
        );
      }
    }
    for (const [x, y, q, c] of v.rings ?? []) {
      put(M.quad, trs(X(x), 1.5, Z(y), (70 + q * 170) / z), rgbOf(c, 0.3), (1 - q) ** 2, 5);
    }
    if (v.aim) {
      put(M.quad, trs(X(v.aim[0]), 1.2, Z(v.aim[1]), 85 / z), rgbOf(v.aim[2], 0.4), 0.5, 5);
    }
    if (v.splash) {
      // Let up by a vortex: a ring of foam spreading, drops flying up and falling back.
      const { x, y, q } = v.splash;
      put(M.quad, trs(X(x), 1.5, Z(y), 40 + q * 160), WHITE, (1 - q) * 0.9, 5);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (let j = 0; j < 12; j++) {
        const t = (j / 12) * Math.PI * 2;
        const d = 30 + q * (90 + rnd(j + 70) * 60);
        put(
          M.ball,
          trs(
            X(x) + Math.cos(t) * d,
            160 * q * (1 - q) * 4 * (0.6 + rnd(j)),
            Z(y) + Math.sin(t) * d,
            9,
          ),
          WHITE,
          1 - q,
          0,
          0.3,
        );
      }
    }
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    weather(arena, th, now);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  };

  return {
    draw,
    resize,
    side(team) {
      if (team != side) {
        side = team;
        resize(...last);
      }
    },
    unproject: (fx, fy, h, size) =>
      unproject(cam, fx, fy, h).map(v => v * size) as [number, number],
    project: (x, y, h, size) => project(cam, x / size, y / size, h),
    destroy() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
};
