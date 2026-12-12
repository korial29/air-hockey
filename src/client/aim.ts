// From the pointer to the own mallet's target. Seen from behind the own goal the depth of the
// table is squeezed by perspective: the half by the centre line takes a few pixels of screen,
// where a slight move of a trackpad sent the mallet far. The own half is spread evenly over the
// screen instead (reach), or the pointer is locked and steers the mallet by its moves (step),
// the same rink units per pixel along and across. Either way a 1€ filter (Casiez et al. 2012)
// takes the tremor out of a slow move and keeps a fast one on time.

import { H, W } from '../shared/constants';

/** The 3D view's eyes, as far as aiming needs them: see Scene3D in three.ts. */
interface Eyes {
  unproject(fx: number, fy: number, h: number, size: number): [number, number];
  project(x: number, y: number, h: number, size: number): [number, number];
}

/** Height of the mallet's middle over the rink: the pointer's plane. */
const UP = 35;

/** Canvas point (fractions) of the middle of the rink at depth x. */
const at = (g: Eyes, x: number, z: number) => g.project(x, (H * z) / 2, UP, z);

/**
 * The rink point for the pointer at canvas fraction (fx, fy): its depth evenly spread on the
 * screen from the own goal line to the centre line, across as under the pointer at that depth.
 * A view with no perspective maps the pointer as it is. Not clamped.
 */
export const reach = (g: Eyes, team: number, z: number, fx: number, fy: number) => {
  const [ax, ay] = at(g, team * W * z, z);
  const [dx, dy] = at(g, (W * z) / 2, z).map((v, i) => v - [ax, ay][i]);
  // How far along the screen from the goal line to the centre line: that far into the half.
  const t = ((fx - ax) * dx + (fy - ay) * dy) / (dx * dx + dy * dy);
  const x = ((team ? 2 - t : t) * W * z) / 2;
  // The pointer, moved along that line to where the rink at that depth is drawn.
  const [px, py] = at(g, x, z);
  return g.unproject(fx + px - ax - t * dx, fy + py - ay - t * dy, UP, z);
};

/**
 * Rink units per CSS pixel of a locked pointer on a canvas px high: the own half's depth over
 * the screen height it takes, the same gain as reach on average.
 */
export const gain = (g: Eyes, team: number, z: number, px: number): number => {
  const [a, b] = [at(g, team * W * z, z), at(g, (W * z) / 2, z)];
  return (W * z) / 2 / (Math.hypot(a[0] - b[0], a[1] - b[1]) * px);
};

/** A locked pointer's move (dx, dy CSS px, scaled by k) in rink units: up the screen is ahead. */
export const step = (team: number, dx: number, dy: number, k: number): [number, number] => {
  const s = team ? -1 : 1;
  return [-dy * k * s, dx * k * s];
};

/**
 * The filter reads the gap between the pointer and its output over this fixed time, in s, not
 * over the time since the last point: raw moves at 1000 Hz made it 16 times what moves at 60 Hz
 * did, and a slow move (400 units/s) lagged 21 ms in browsers without them (Safari, Firefox),
 * against 6 ms in Chromium. Now 5 and 8 ms, and a ±8 unit tremor at 120 Hz stays within 2 units.
 */
const GAP = 0.002;

/**
 * A 1€ filter on a point: f(x, y, t ms) gives the filtered point. Cut-off MIN Hz at rest, rising
 * by BETA Hz per rink unit/s of speed, so a quick swing gets through with no lag to speak of.
 * The speed is the gap to the output over GAP, whatever the pointer's event rate.
 * The first point, and the first after a pause of over half a second, is taken as it is.
 */
export const oneEuro = (MIN = 1.5, BETA = 0.012) => {
  let p: [number, number] = [0, 0];
  let v = [0, 0];
  let at = -1;
  const alpha = (hz: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * hz * dt));
  return (x: number, y: number, t: number): [number, number] => {
    const dt = (t - at) / 1000;
    if (at < 0 || dt > 0.5) {
      v = [0, 0];
      p = [x, y];
    } else if (dt > 0) {
      // The speed, itself smoothed at 1 Hz, sets the cut-off.
      const a = alpha(1, dt);
      v = [0, 1].map(i => v[i] + a * (([x, y][i] - p[i]) / GAP - v[i]));
      const b = alpha(MIN + BETA * Math.hypot(v[0], v[1]), dt);
      p = [p[0] + b * (x - p[0]), p[1] + b * (y - p[1])];
    }
    at = t;
    return p;
  };
};
