import { describe, expect, it } from 'vitest';
import type { PlayerInfo, Rank, Snapshot } from '../shared/types';
import { W } from '../shared/constants';
import {
  BOT,
  CH,
  SIDE,
  TALL,
  TOP,
  WIDE,
  byTeam,
  fit,
  flow,
  frameOf,
  podium,
  rnd,
  sample,
  shown,
} from './util';

const snap = (x: number, paddles: { id: number; x: number; y: number }[] = []): Snapshot => ({
  tick: 0,
  score: [0, 0],
  puck: { x, y: x, vx: x, vy: 0 },
  paddles,
});

describe('frames', () => {
  it('frames the rink 2.2:1 with its bands, 5:3', () => {
    expect(CH).toBe(TOP + 1125 + BOT);
    expect(W / CH).toBeCloseTo(5 / 3);
    expect(WIDE).toEqual({ x: SIDE, y: 0, w: W + 2 * SIDE, h: 1125 });
  });

  it('picks WIDE for a canvas as wide as a phone on its side, TALL otherwise', () => {
    expect(WIDE.w / WIDE.h).toBeCloseTo(2.6, 2);
    expect(frameOf(844 / 390)).toBe(WIDE);
    expect(frameOf(800 / 360)).toBe(WIDE);
    expect(frameOf(4 / 3)).toBe(TALL);
    expect(frameOf(1.5)).toBe(TALL);
  });

  it('fits the frame that draws the rink biggest in a room', () => {
    // A wide page: 1600 × 600 CSS px left for the game, height-bound.
    const [F, z] = fit(1600, 600);
    expect(F).toBe(WIDE);
    expect(z).toBeCloseTo(600 / WIDE.h);
    // The rink a third bigger than in TALL there (H / CH of the height).
    expect((z * W) / (fit(600 * (W / CH), 600)[1] * W)).toBeCloseTo(CH / WIDE.h);
    // Width-bound: TALL, the full width.
    expect(fit(800, 900)).toEqual([TALL, 800 / W]);
    // Never past the room.
    for (const [w, h] of [
      [1000, 700],
      [300, 900],
      [2400, 500],
    ]) {
      const [G, k] = fit(w, h);
      expect(G.w * k).toBeLessThanOrEqual(w + 1e-9);
      expect(G.h * k).toBeLessThanOrEqual(h + 1e-9);
    }
  });
});

describe('sample', () => {
  const buf = [
    { t: 0, s: snap(0, [{ id: 1, x: 0, y: 0 }]) },
    {
      t: 100,
      s: snap(100, [
        { id: 1, x: 100, y: 50 },
        { id: 2, x: 7, y: 8 },
      ]),
    },
    { t: 200, s: snap(300) },
  ];

  it('returns nothing on an empty buffer', () => {
    expect(sample([], 50)).toBeUndefined();
  });

  it('interpolates the puck and paddles between the bracketing snapshots', () => {
    const s = sample(buf, 25)!;
    expect(s.puck).toEqual({ x: 25, y: 25, vx: 100, vy: 0 });
    expect(s.paddles).toEqual([
      { id: 1, x: 25, y: 12.5 },
      { id: 2, x: 7, y: 8 },
    ]);
    expect(sample(buf, 150)!.puck.x).toBe(200);
  });

  it('holds the last snapshot when starved and the first one when too early', () => {
    expect(sample(buf, 500)).toBe(buf[2].s);
    expect(sample(buf, 200)).toBe(buf[2].s);
    expect(sample(buf, -10)).toBe(buf[0].s);
  });
});

describe('byTeam', () => {
  it('groups players by team, keeping order', () => {
    const p = (id: number, team: 0 | 1): PlayerInfo => ({
      id,
      team,
      name: `p${id}`,
      color: '#000',
    });
    const players = [p(1, 1), p(2, 0), p(3, 1)];
    expect(byTeam(players)).toEqual([[players[1]], [players[0], players[2]]]);
  });
});

const rank = (id: number, goals: number): Rank => ({
  id,
  name: `p${id}`,
  color: '#000',
  team: 0,
  points: 100 - id,
  goals,
  hits: 0,
});

describe('podium', () => {
  it('keeps the three best scorers, most goals first', () => {
    const r = [rank(1, 2), rank(2, 5), rank(3, 1), rank(4, 3)];
    expect(podium(r).map(p => p.id)).toEqual([2, 4, 1]);
  });

  it('orders ties by the ranking array', () => {
    const r = [rank(1, 1), rank(2, 4), rank(3, 4), rank(4, 4)];
    expect(podium(r).map(p => p.id)).toEqual([2, 3, 4]);
  });

  it('keeps players without a goal, in ranking order, and leaves missing steps empty', () => {
    expect(podium([rank(1, 0), rank(2, 3), rank(3, 0)]).map(p => p.id)).toEqual([2, 1, 3]);
    expect(podium([rank(1, 0)]).map(p => p.id)).toEqual([1]);
    expect(podium([])).toEqual([]);
  });

  it('leaves out players who left', () => {
    expect(podium([{ ...rank(1, 9), left: true }, rank(2, 0)]).map(p => p.id)).toEqual([2]);
  });

  it('does not reorder the ranking it reads', () => {
    const r = [rank(1, 1), rank(2, 5)];
    podium(r);
    expect(r.map(p => p.id)).toEqual([1, 2]);
  });
});

describe('flow', () => {
  it('fills rows left to right and wraps', () => {
    expect(flow([3, 4, 2, 5], 8, 3)).toEqual([
      [0, 0],
      [3, 0],
      [0, 1],
      [2, 1],
    ]);
  });

  it('stops at the last row, and gives an oversized item a row of its own', () => {
    expect(flow([3, 4, 2, 5], 8, 1)).toEqual([
      [0, 0],
      [3, 0],
    ]);
    expect(flow([12, 1], 8, 2)).toEqual([
      [0, 0],
      [0, 1],
    ]);
    expect(flow([], 8, 2)).toEqual([]);
    expect(flow([1], 8, 0)).toEqual([]);
  });
});

describe('shown', () => {
  it('shows every line that fits', () => {
    expect(shown(5, 9)).toEqual([5, 0]);
    expect(shown(9, 9)).toEqual([9, 0]);
  });

  it('keeps the last line for "+N more" past the fit', () => {
    expect(shown(16, 7)).toEqual([6, 10]);
    expect(shown(3, 0)).toEqual([0, 3]);
    expect(shown(0, 0)).toEqual([0, 0]);
  });
});

describe('rnd', () => {
  it('is deterministic and in [0, 1)', () => {
    const v = Array.from({ length: 500 }, (_, i) => rnd(i));
    expect(v).toEqual(Array.from({ length: 500 }, (_, i) => rnd(i)));
    expect(Math.min(...v)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...v)).toBeLessThan(1);
    // Spread out, not stuck in a corner of the range.
    expect(v.filter(x => x < 0.5).length).toBeGreaterThan(200);
    expect(v.filter(x => x < 0.5).length).toBeLessThan(300);
  });
});
