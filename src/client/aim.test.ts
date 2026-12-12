import { describe, expect, it } from 'vitest';
import { H, W } from '../shared/constants';
import { gain, oneEuro, reach, step } from './aim';
import { camera, project, unproject } from './camera';

/** The 3D view's eyes on a 1440 × 800 window, as Scene3D gives them (size z in rink units). */
const eyes = (team: number) => {
  const cam = camera(team, 1440, 800, 0.065);
  return {
    unproject: (fx: number, fy: number, h: number, z: number) =>
      unproject(cam, fx, fy, h).map(v => v * z) as [number, number],
    project: (x: number, y: number, h: number, z: number) => project(cam, x / z, y / z, h),
  };
};

describe('reach', () => {
  it('spreads the own half evenly from the goal line to the centre line, both ends, any size', () => {
    for (const team of [0, 1]) {
      const g = eyes(team);
      for (const z of [1, 2]) {
        const near = g.project(team * W * z, (H * z) / 2, 35, z);
        const mid = g.project((W * z) / 2, (H * z) / 2, 35, z);
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
          const [x, y] = reach(g, team, z, 0.5, near[1] + t * (mid[1] - near[1]));
          // A quarter of the screen span is a quarter of the half, wherever it is.
          expect(team ? W * z - x : x).toBeCloseTo((t * W * z) / 2, 0);
          expect(y).toBeCloseTo((H * z) / 2, 0);
        }
      }
    }
  });

  it('gives the half by the centre line as much screen as the half by the goal', () => {
    // Perspective drew the far quarter of the own half on a sliver of the screen.
    const g = eyes(0);
    const fy = (x: number) => g.project(x, H / 2, 35, 1)[1];
    const [goal, quarter, centre] = [fy(0), fy(W / 4), fy(W / 2)];
    expect(quarter - centre).toBeLessThan((goal - quarter) * 0.8);
    // Now the pointer halfway up that span is halfway into the half.
    expect(reach(g, 0, 1, 0.5, (goal + centre) / 2)[0]).toBeCloseTo(W / 4, 0);
  });

  it('keeps the mallet across under the pointer, at the depth it is drawn', () => {
    for (const team of [0, 1]) {
      const g = eyes(team);
      for (const fx of [0.2, 0.5, 0.8]) {
        const [x, y] = reach(g, team, 1, fx, 0.8);
        expect(g.project(x, y, 35, 1)[0]).toBeCloseTo(fx, 6);
      }
    }
  });
});

describe('step', () => {
  it('sends a locked move up the screen ahead, to the right as the view shows it', () => {
    for (const team of [0, 1]) {
      const g = eyes(team);
      const k = gain(g, team, 1, 800);
      const from: [number, number] = [team ? W - 600 : 600, H / 2];
      const [dx, dy] = step(team, 10, -10, k);
      const [a, b] = [from, [from[0] + dx, from[1] + dy]].map(([x, y]) => g.project(x, y, 35, 1));
      expect(b[0]).toBeGreaterThan(a[0]);
      expect(b[1]).toBeLessThan(a[1]);
      // As far along as across, in rink units.
      expect(Math.abs(dx)).toBeCloseTo(Math.abs(dy));
    }
  });

  it('crosses the own half in the screen height it takes, whatever the size', () => {
    for (const z of [1, 2]) {
      const g = eyes(0);
      const near = g.project(0, (H * z) / 2, 35, z)[1];
      const mid = g.project((W * z) / 2, (H * z) / 2, 35, z)[1];
      const px = (near - mid) * 800;
      expect(step(0, 0, -px, gain(g, 0, z, 800))[0]).toBeCloseTo((W * z) / 2);
    }
  });
});

describe('oneEuro', () => {
  it('takes the first point as it is, and again after a pause', () => {
    const f = oneEuro();
    expect(f(100, 200, 0)).toEqual([100, 200]);
    expect(f(300, 200, 1000)).toEqual([300, 200]);
  });

  it('calms a tremor at rest and lets a quick swing through', () => {
    const f = oneEuro();
    f(500, 500, 0);
    // A tremor of ±8 units at 120 Hz: the filtered point stays within a unit or two.
    let worst = 0;
    for (let i = 1; i <= 120; i++) {
      const [x] = f(500 + (i % 2 ? 8 : -8), 500, i * 8.33);
      worst = Math.max(worst, Math.abs(x - 500));
    }
    expect(worst).toBeLessThan(2);
    // A swing of 1000 units in 100 ms: the target is past 90 % of it when the hand stops.
    const g = oneEuro();
    g(0, 0, 0);
    let x = 0;
    for (let i = 1; i <= 12; i++) {
      [x] = g(Math.min(1000, i * 100), 0, i * 8.33);
    }
    expect(x).toBeGreaterThan(900);
  });

  it('keeps a slow move as close at 60 Hz as at 1000 Hz', () => {
    // 400 units/s for 150 ms, one point per event: how far behind the last one the output is.
    const behind = (ms: number) => {
      const f = oneEuro();
      f(0, 0, 0);
      let [x, t] = [0, 0];
      for (let i = 1; i * ms <= 150; i++) {
        t = i * ms;
        [x] = f(0.4 * t, 0, t);
      }
      return 0.4 * t - x;
    };
    // 10 ms of the move behind at most (4 units), either rate: 21 ms at 60 Hz before.
    expect(behind(1)).toBeLessThan(4);
    expect(behind(1000 / 60)).toBeLessThan(4);
  });

  it('stands still when no time went by', () => {
    const f = oneEuro();
    f(0, 0, 0);
    const p = f(100, 0, 16);
    expect(f(400, 0, 16)).toEqual(p);
  });
});
