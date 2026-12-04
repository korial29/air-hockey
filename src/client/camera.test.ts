import { describe, expect, it } from 'vitest';
import { H, W } from '../shared/constants';
import { BH, BT, CAP, camera, project, unproject } from './camera';
import { TALL, WIDE } from './util';

describe('camera', () => {
  // A laptop (TALL, 1000 × 600 px) and a phone on its side (WIDE, 844 × 324 px).
  const views = [
    [TALL, 1000, 600],
    [WIDE, 844, 324],
  ] as const;

  it('finds the rink point under the pointer, and back, from either end of the table', () => {
    for (const [L, w, h] of views) {
      for (const team of [0, 1]) {
        const cam = camera(team, w, h, L);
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
      const cam = camera(team, 1000, 600, TALL);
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

  it('fits the whole table, boards included, between the round label and the canvas foot', () => {
    for (const [L, w, h] of views) {
      const cam = camera(0, w, h, L);
      const corners = [-1, 1].flatMap(sx =>
        [-1, 1].flatMap(sz =>
          [0, BH + CAP].map(y =>
            project(cam, W / 2 + sx * (W / 2 + BT), H / 2 + sz * (H / 2 + BT), y),
          ),
        ),
      );
      for (const [fx, fy] of corners) {
        expect(fx).toBeGreaterThanOrEqual(-1e-9);
        expect(fx).toBeLessThanOrEqual(1 + 1e-9);
        // Below the label in the top band (none on WIDE), above the canvas foot.
        expect(fy * L.h).toBeGreaterThanOrEqual((L.y ? L.y + 25 : L.h * 0.05) - 1e-6);
        expect(fy).toBeLessThanOrEqual(1);
      }
      // It fills the height it is given.
      expect(Math.min(...corners.map(c => c[1])) * L.h).toBeCloseTo(L.y ? L.y + 25 : L.h * 0.05);
    }
  });

  it('meets a point above the horizon at the far end, never behind the eyes', () => {
    const cam = camera(0, 1000, 600, TALL);
    const [x] = unproject(cam, 0.5, -5, 0);
    expect(x).toBeGreaterThan(W);
  });
});
