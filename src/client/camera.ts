// The player's eyes over the table: pure maths, no DOM, unit-tested. Base units: the rink is
// W × H whatever its size, its centre at the origin; x → X, y → Z, height → Y.
import { H, W } from '../shared/constants';

export type V3 = [number, number, number];
export type M4 = Float32Array;

/** Boards: height above the rink, thickness. Their caps go CAP higher. */
export const BH = 70;
export const BT = 40;
export const CAP = 12;
/**
 * The eyes, about a real table (1 unit ≈ 1 mm): EYE above the rink, BACKOFF behind the own goal
 * line, aimed at AIM of the half-length past the centre.
 */
const EYE = 1000;
const BACKOFF = 200;
const AIM = 0.2;
/** Focal length: a 57° vertical field of view, before the fit zooms it. */
const FOCAL = 1 / Math.tan(0.5);
/** How much wider than true the table may be drawn at most (see camera). */
const STRETCH = 2;
/** The canvas foot left free, a fraction of its height. */
const FOOT = 0.02;
const NEAR = 200;
const FAR = 20000;

export const mul = (a: M4, b: M4): M4 => {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) {
        s += a[k * 4 + j] * b[i * 4 + k];
      }
      o[i * 4 + j] = s;
    }
  }
  return o;
};

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Clip-space x, y of p (divided by w), and w: negative behind the eyes. */
export const clip = (m: M4, p: V3): [number, number, number] => {
  const v = [0, 1, 2, 3].map(i => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);
  return [v[0] / v[3], v[1] / v[3], v[3]];
};

export interface Camera {
  /** View-projection, fit to the frame. */
  VP: M4;
  eye: V3;
  /** Right, up and forward unit vectors. */
  rt: V3;
  up: V3;
  fw: V3;
  aspect: number;
  /** Clip-space zoom (x, y) and shift (x, y) that fit the table to the frame. */
  fit: [number, number, number, number];
}

/** Eyes at eye, looking at to, through a lens of that focal length: view-projection, axes. */
export const look = (eye: V3, to: V3, focal: number, aspect: number) => {
  const fw = norm(sub(to, eye));
  const rt = norm(cross(fw, [0, 1, 0]));
  const up = cross(rt, fw);
  // prettier-ignore
  const view = new Float32Array([
    rt[0], up[0], -fw[0], 0,
    rt[1], up[1], -fw[1], 0,
    rt[2], up[2], -fw[2], 0,
    -dot(rt, eye), -dot(up, eye), dot(fw, eye), 1,
  ]);
  // prettier-ignore
  const persp = new Float32Array([
    focal / aspect, 0, 0, 0,
    0, focal, 0, 0,
    0, 0, (NEAR + FAR) / (NEAR - FAR), -1,
    0, 0, (2 * NEAR * FAR) / (NEAR - FAR), 0,
  ]);
  return { PV: mul(persp, view), rt, up, fw };
};

/**
 * The eyes of a player of that team, standing behind their own goal (the left one for team 0) and
 * looking down the table, on a canvas of aspect w / h: the table, boards included, spans the full
 * width, and fits between top (a fraction of the height, under the round line) and the foot. Seen
 * down its length the table is a trapezoid much wider than tall: on a landscape screen it is drawn
 * up to STRETCH times wider than true to reach the edges (the pointer follows: see unproject).
 */
export const camera = (team: number, w: number, h: number, top: number): Camera => {
  const s = team ? -1 : 1;
  const eye: V3 = [-s * (W / 2 + BACKOFF), EYE, 0];
  const aspect = w / h;
  const { PV, rt, up, fw } = look(eye, [s * (W / 2) * AIM, 0, 0], FOCAL, aspect);
  const pts: number[][] = [];
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      for (const y of [0, BH + CAP]) {
        pts.push(clip(PV, [x * (W / 2 + BT), y, z * (H / 2 + BT)]));
      }
    }
  }
  const [x0, x1, y0, y1] = [0, 1].flatMap(k => [
    Math.min(...pts.map(p => p[k])),
    Math.max(...pts.map(p => p[k])),
  ]);
  // Clip-space y of the foot and the top of the room the table has.
  const ry = [2 * FOOT - 1, 1 - 2 * top];
  // Full width, true to shape when the height allows; else squeezed in height, up to STRETCH.
  const sy = Math.min(2 / (x1 - x0), (ry[1] - ry[0]) / (y1 - y0));
  const sx = Math.min(sy * STRETCH, 2 / (x1 - x0));
  const fit: Camera['fit'] = [
    sx,
    sy,
    -(sx * (x0 + x1)) / 2,
    (ry[0] + ry[1]) / 2 - (sy * (y0 + y1)) / 2,
  ];
  const F = new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, fit[2], fit[3], 0, 1]);
  return { VP: mul(F, PV), eye, rt, up, fw, aspect, fit };
};

/** Canvas fraction (0..1 from the top left) → base rink units, on the plane h above the rink. */
export const unproject = (
  { fit: [sx, sy, tx, ty], aspect, eye, rt, up, fw }: Camera,
  fx: number,
  fy: number,
  h: number,
): [number, number] => {
  const dx = (((2 * fx - 1 - tx) / sx) * aspect) / FOCAL;
  const dy = (1 - 2 * fy - ty) / sy / FOCAL;
  const d = [0, 1, 2].map(i => rt[i] * dx + up[i] * dy + fw[i]);
  // A point above the horizon never meets the plane: the far end of the table instead.
  const t = d[1] < -1e-6 ? (h - eye[1]) / d[1] : 1e6;
  return [eye[0] + t * d[0] + W / 2, eye[2] + t * d[2] + H / 2];
};

/** Base rink point (h above the rink) → canvas fraction. */
export const project = (cam: Camera, x: number, y: number, h: number): [number, number] => {
  const [cx, cy] = clip(cam.VP, [x - W / 2, h, y - H / 2]);
  return [(cx + 1) / 2, (1 - cy) / 2];
};
