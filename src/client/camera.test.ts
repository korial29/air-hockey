import { describe, expect, it } from 'vitest';
import { H, W } from '../shared/constants';
import { BH, BT, CAP, camera, project, unproject } from './camera';

describe('camera', () => {
  // A 5:3 box, a browser window, a phone on its side: w, h, the top of the table's room.
  const views = [
    [1000, 600, 0.09],
    [1440, 800, 0.065],
    [844, 324, 0.16],
  ] as const;

  it('finds the rink point under the pointer, and back, from either end of the table', () => {
    for (const [w, h, top] of views) {
      for (const team of [0, 1]) {
        const cam = camera(team, w, h, top);
        for (const [x, y] of [
          [100, 100],
          [W / 2, H / 2],
          [W - 80, H - 300],
          [600, 1000],
        ]) {
          for (const lift of [0, 35]) {
            const [fx, fy] = project(cam, x, y, lift);
            const [u, v] = unproject(cam, fx, fy, lift);
            expect(u).toBeCloseTo(x, 2);
            expect(v).toBeCloseTo(y, 2);
          }
        }
      }
    }
  });

  it('stands behind the own goal: the own end near the bottom, the opponents far up', () => {
    for (const team of [0, 1]) {
      const cam = camera(team, 1000, 600, 0.09);
      const own = project(cam, team ? W : 0, H / 2, 0);
      const theirs = project(cam, team ? 0 : W, H / 2, 0);
      expect(own[1]).toBeGreaterThan(theirs[1]);
      expect(own[0]).toBeCloseTo(0.5);
      expect(theirs[0]).toBeCloseTo(0.5);
      // Up the screen is left for team 0's right hand: a mirror for team 1.
      const top = project(cam, W / 2, 0, 0)[0];
      expect(team ? top > 0.5 : top < 0.5).toBe(true);
    }
  });

  it('spans the full width, boards included, under the top and above the foot', () => {
    for (const [w, h, top] of views) {
      const cam = camera(0, w, h, top);
      const corners = [-1, 1].flatMap(sx =>
        [-1, 1].flatMap(sz =>
          [0, BH + CAP].map(y =>
            project(cam, W / 2 + sx * (W / 2 + BT), H / 2 + sz * (H / 2 + BT), y),
          ),
        ),
      );
      const xs = corners.map(c => c[0]);
      const ys = corners.map(c => c[1]);
      // A phone on its side would need more than the stretch allows: the table keeps the height.
      if (w / h < 2) {
        expect(Math.min(...xs)).toBeCloseTo(0);
        expect(Math.max(...xs)).toBeCloseTo(1);
      }
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(-1e-6);
      expect(Math.max(...xs)).toBeLessThanOrEqual(1 + 1e-6);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(top - 1e-6);
      expect(Math.max(...ys)).toBeLessThanOrEqual(0.98 + 1e-6);
    }
  });

  it('draws the table no more than twice as wide as true', () => {
    for (const [w, h, top] of views) {
      const { fit } = camera(0, w, h, top);
      expect(fit[0] / fit[1]).toBeGreaterThanOrEqual(1 - 1e-9);
      expect(fit[0] / fit[1]).toBeLessThanOrEqual(2 + 1e-9);
    }
  });

  it('meets a point above the horizon at the far end, never behind the eyes', () => {
    const cam = camera(0, 1000, 600, 0.09);
    const [x] = unproject(cam, 0.5, -5, 0);
    expect(x).toBeGreaterThan(W);
  });
});
