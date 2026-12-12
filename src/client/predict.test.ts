import { describe, expect, it } from 'vitest';
import { obstacles } from '../shared/arena';
import {
  GOAL,
  H,
  ICEBERG_HP,
  PADDLE_MAX_SPEED,
  PADDLE_R,
  PUCK_R,
  RESPAWN,
  SNAP_EVERY,
  TICK_HZ,
  W,
} from '../shared/constants';
import { HOLD, createWorld, step } from '../shared/physics';
import type { Puck, Snapshot } from '../shared/types';
import { MAX_LAG, latency, predict, rebase, reset, view } from './predict';

/** One physics step, ms. */
const DT = 1000 / TICK_HZ;
const ME = 3;
const OTHER = 4;

const snap = (
  puck: Partial<Puck>,
  paddles = [{ id: ME, x: 300, y: 450 }],
  score: [number, number] = [0, 0],
): Snapshot => ({
  tick: 0,
  score,
  puck: { x: 800, y: 450, vx: 0, vy: 0, ...puck },
  paddles,
});

/** A prediction on the classic (empty) rink, as the match message sets it. */
const classic = () => {
  const p = predict();
  reset(p, 'play', 'classic');
  return p;
};

/** Drawn puck and own paddle at time t. */
const draw = (p: ReturnType<typeof predict>, s: Snapshot, t: number, target?: [number, number]) => {
  const v = view(p, s, t, target)!;
  return { puck: v.puck, me: v.paddles.find(q => q.id == ME), v };
};

describe('predict', () => {
  it('draws nothing before the first snapshot', () => {
    expect(view(classic(), undefined, 100)).toBeUndefined();
  });

  it('moves the own paddle toward the pointer at the host speed cap, inside its half', () => {
    const p = classic();
    // The puck out of the paddle's way.
    const s = snap({ y: 950 }, [
      { id: ME, x: 200, y: 450 },
      { id: OTHER, x: 1400, y: 450 },
    ]);
    rebase(p, s, ME, 0);
    expect(p.me).toMatchObject({ id: ME, team: 0, x: 200, y: 450 });
    expect(p.w.paddles.find(q => q.id == OTHER)).toMatchObject({ team: 1, x: 1400 });

    // 8 steps of PADDLE_MAX_SPEED / TICK_HZ = 25 units.
    const a = draw(p, s, 8.5 * DT, [700, 450]);
    expect(a.me!.x).toBeCloseTo(200 + (8 * PADDLE_MAX_SPEED) / TICK_HZ);
    // Other paddles are drawn from the interpolated snapshot, untouched.
    expect(a.v.paddles.find(q => q.id == OTHER)).toBe(s.paddles[1]);

    // A target across the centre line stops at the line, as on the host.
    let b = draw(p, s, 9 * DT, [W / 2 + 200, 450]);
    for (let t = 10 * DT; t < 500; t += 16) {
      b = draw(p, s, t);
    }
    expect(b.me).toMatchObject({ x: W / 2 - PADDLE_R, y: 450 });
  });

  it('moves the own paddle at the host speed cap whatever the round trip, snapshots coming or not', () => {
    // N steps far from its target, drawn at 240 Hz, a snapshot every 4 steps (60 Hz) or none.
    const N = 40;
    const moved = (rtt: number, snaps: boolean, off: number) => {
      const p = classic();
      if (rtt) {
        latency(p, rtt);
      }
      const s = snap({ y: 950 }, [{ id: ME, x: 100, y: 100 }]);
      // Past the first round trip: time before it would read as no snapshot yet.
      const t0 = 1000;
      rebase(p, s, ME, t0);
      draw(p, s, t0, [100, 100]);
      for (let i = 1; i <= N; i++) {
        const t = t0 + (i + off) * DT;
        if (snaps && i % 4 == 0) {
          rebase(p, s, ME, t);
        }
        draw(p, s, t, [W / 2 - PADDLE_R, 1000]);
      }
      return Math.hypot(p.me!.x - 100, p.me!.y - 100);
    };
    // The host's N steps of PADDLE_MAX_SPEED / TICK_HZ, give or take the step the clock stands in.
    const step = PADDLE_MAX_SPEED / TICK_HZ;
    for (const rtt of [0, 40, 100, 160]) {
      for (const snaps of [true, false]) {
        for (const off of [0.1, 0.5, 0.9]) {
          expect(Math.abs(moved(rtt, snaps, off) - N * step)).toBeLessThanOrEqual(step + 1e-6);
        }
      }
    }
  });

  it("holds the own paddle still while a genie's spell holds it on the host, then lets it go", () => {
    const p = classic();
    const s = (cast: number) => ({
      ...snap({}, [{ id: ME, x: 200, y: 450 }]),
      obs: [{ hits: 0, since: -1, angle: 0, cast, victim: ME }],
    });
    rebase(p, s(-1), ME, 0);
    draw(p, s(-1), DT, [700, 450]);
    // Struck: it stays where the local course has it.
    rebase(p, s(0), ME, 2 * DT);
    const x = p.me!.x;
    expect(draw(p, s(0), 100 * DT).me!.x).toBe(x);
    // Free again: on toward the pointer.
    rebase(p, s(-1), ME, 101 * DT);
    expect(draw(p, s(-1), 110 * DT).me!.x).toBeGreaterThan(x);
  });

  it('jumps the puck to a serve off a genie, the score unchanged: no glide across the rink', () => {
    const p = classic();
    rebase(p, { ...snap({ x: 800, y: 450, vx: 600 }), live: true }, ME, 0);
    draw(p, snap({}), 10 * DT);
    const s = { ...snap({ x: 1500, y: 562 }), live: false };
    rebase(p, s, ME, 12 * DT);
    expect(draw(p, s, 12 * DT).puck).toMatchObject({ x: 1500, y: 562 });
  });

  it('redirects the puck on an own hit at once and ignores snapshots that miss it for a while', () => {
    const p = classic();
    rebase(p, snap({ x: 420, vx: -2000 }), ME, 0);
    expect(draw(p, snap({}), DT / 2).puck.vx).toBeLessThan(0);
    // Contact in 3 steps: the very frame that reaches it shows the puck going back.
    const hit = draw(p, snap({}), 46).puck;
    expect(hit.vx).toBeGreaterThan(0);

    // The host has not seen the hit yet: its puck still comes in.
    rebase(p, snap({ x: 380, vx: -1900 }), ME, 50);
    expect(p.w.puck.vx).toBeGreaterThan(0);

    // Past the grace period, a disagreeing host wins, without a jump on screen.
    const t = 300;
    const before = draw(p, snap({}), t).puck;
    rebase(p, snap({ x: 600, y: 200, vx: -100 }), ME, t);
    expect(p.w.puck).toMatchObject({ x: 600, y: 200, vx: -100 });
    const after = draw(p, snap({}), t).puck;
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('rebases on a snapshot and slides the drawn puck onto it', () => {
    const p = classic();
    rebase(p, snap({ x: 800, y: 450, vx: 1000 }), ME, 0);
    let t = 0;
    for (; t < 100; t += 16) {
      draw(p, snap({}), t);
    }
    const shown = draw(p, snap({}), t).puck;
    const n = { x: 900, y: 300, vx: -500, vy: 200 };
    rebase(p, snap(n), ME, t);
    expect(p.w.puck).toEqual(n);
    expect(draw(p, snap({}), t).puck).toMatchObject({ x: shown.x, y: shown.y });

    // Reference: the snapshot simulated without any correction.
    const ref = createWorld('classic');
    Object.assign(ref.puck, n);
    let err = Infinity;
    // Two steps per frame for 500 ms.
    for (let i = 1; i <= 500 / (2 * DT); i++) {
      step(ref, 1 / TICK_HZ);
      step(ref, 1 / TICK_HZ);
      const d = draw(p, snap({}), t + i * 2 * DT + 0.1).puck;
      const e = Math.hypot(d.x - ref.puck.x, d.y - ref.puck.y);
      // The gap shrinks every frame, never in one go.
      expect(e).toBeLessThan(err);
      if (i == 1) {
        expect(e).toBeGreaterThan(Math.hypot(shown.x - n.x, shown.y - n.y) / 2);
      }
      err = e;
    }
    expect(err).toBeLessThan(0.5);
  });

  it('smooths the measured round trip, half of it the lag, capped', () => {
    const p = classic();
    expect(p.lag).toBe(0);
    latency(p, 60);
    expect([p.rtt, p.lag]).toEqual([60, 30]);
    latency(p, 100);
    expect([p.rtt, p.lag]).toEqual([70, 35]);
    for (let i = 0; i < 50; i++) {
      latency(p, 1000);
    }
    expect(p.lag).toBe(MAX_LAG);
  });

  it('draws the puck where the host has it now: the snapshot is lag ms old', () => {
    // Times from 1000 ms on: page clocks start at 0, the game comes later.
    const p = classic();
    latency(p, 80);
    rebase(p, snap({ x: 800, y: 450, vx: 1000 }), ME, 1000);
    // 40 ms at 1000 units per s: 40 units further than the snapshot says, at once.
    expect(draw(p, snap({}), 1000).puck.x).toBeCloseTo(840, 0);
    // The next snapshot, on time, changes nothing drawn: no jump, no gap to fade.
    const before = draw(p, snap({}), 1016).puck.x;
    rebase(p, snap({ x: 816, y: 450, vx: 1000 }), ME, 1016);
    expect(draw(p, snap({}), 1016).puck.x).toBeCloseTo(before, 6);
    expect(Math.hypot(...p.o)).toBeLessThan(0.5);
    // Frozen host (break): drawn as is.
    reset(p, 'break', 'classic');
    rebase(p, snap({ x: 500, y: 450, vx: 1000 }), ME, 1032);
    expect(p.w.puck.x).toBe(500);
  });

  it('records each contact once for the sounds: paddle, board', () => {
    const p = classic();
    // Toward the own paddle, then on to the left board.
    rebase(p, snap({ x: 500, y: 450, vx: -1500 }), ME, 1000);
    for (let t = 1000; t < 1400; t += 16) {
      draw(p, snap({}), t);
    }
    expect(p.fx[0]).toEqual(['hit', ME]);
    expect(p.fx.filter(([k]) => k == 'hit')).toHaveLength(1);
    p.fx.length = 0;
    // Straight at the top board, nothing else around.
    rebase(p, snap({ x: 1000, y: 200, vy: -1500 }, []), ME, 2000);
    for (let t = 2000; t < 2200; t += 16) {
      draw(p, snap({}, []), t);
    }
    expect(p.fx).toEqual([['wall', -1]]);
  });

  it('keeps a puck at rest still whatever the snapshot timing', () => {
    const p = classic();
    const s = snap({ x: 500.0625, y: 299.9375 });
    for (let t = 0; t < 3000; t += 16.7) {
      if ((t | 0) % 3) {
        rebase(p, s, ME, t + ((t * 7) % 5));
      }
      const { puck } = draw(p, s, t + 5, [300, 450]);
      expect(puck).toMatchObject({ x: 500.0625, y: 299.9375, vx: 0, vy: 0 });
    }
  });

  it('tracks a fast puck through jittery snapshots without shaking', () => {
    // Host: a puck bouncing between the top and bottom walls; snapshots every SNAP_EVERY ticks,
    // 30 ms latency plus up to 6 ms of jitter.
    const host = createWorld('classic');
    Object.assign(host.puck, { x: 300, y: 450, vx: 300, vy: 2000 });
    const truth: Puck[] = [];
    const arrivals: [number, Snapshot][] = [];
    for (let i = 0; i < 2 * TICK_HZ; i++) {
      step(host, 1 / TICK_HZ);
      truth.push({ ...host.puck });
      if (i % SNAP_EVERY == 0) {
        const jitter = (((i / SNAP_EVERY) * 2 * 37) % 7) * (6 / 7);
        arrivals.push([i * DT + 30 + jitter, snap({ ...host.puck }, [])]);
      }
    }
    const p = classic();
    let last: Puck | undefined;
    let worst = 0;
    let shake = 0;
    for (let t = 100; t < 1800; t += 1000 / 60) {
      while (arrivals[0][0] <= t) {
        const [at, s] = arrivals.shift()!;
        rebase(p, s, ME, at);
      }
      const d = draw(p, snap({}, []), t).puck;
      // Host state the client should show, 30 ms in the past.
      const h = truth[Math.round((t - 30) / DT)];
      worst = Math.max(worst, Math.hypot(d.x - h.x, d.y - h.y));
      if (last) {
        // Away from the walls, frame-to-frame motion follows the host puck's own motion over the
        // same frame: no back-and-forth. Bounce frames are left to `worst`: there a few units of
        // lead shift where the path folds, which says nothing about smoothness.
        const g = truth[Math.round((t - 1000 / 60 - 30) / DT)];
        const near = (y: number) => y < 80 || y > H - 80;
        if (![d.y, last.y, h.y, g.y].some(near)) {
          const moved = Math.hypot(d.x - last.x, d.y - last.y);
          shake = Math.max(shake, Math.abs(moved - Math.hypot(h.x - g.x, h.y - g.y)));
        }
      }
      last = d;
    }
    // Never more than a quarter of the puck off.
    expect(worst).toBeLessThan(PUCK_R / 4);
    expect(shake).toBeLessThan(4);
  });

  it('freezes the puck on a local goal, leaving the score and the serve to the host', () => {
    const p = classic();
    rebase(p, snap({ x: 60, y: 450, vx: -2000 }), ME, 0);
    const a = draw(p, snap({}), 150).puck;
    expect(p.w.score).toEqual([0, 0]);
    expect(p.wait).toBe(true);
    expect(a.x).toBeLessThan(0);
    expect(a).toMatchObject({ vx: 0, vy: 0 });
    expect(draw(p, snap({}), 300).puck).toEqual(a);

    // The host scores and serves: the new score rebases the puck as is.
    rebase(p, snap({ x: W / 4, y: 450 }, undefined, [0, 1]), ME, 310);
    expect(p.wait).toBe(false);
    expect(draw(p, snap({}), 310).puck).toMatchObject({ x: W / 4, y: 450 });
  });

  it.each(['break', 'end'] as const)(
    'draws snapshots as they are in %s, then restarts from the respawn',
    phase => {
      const p = classic();
      rebase(p, snap({ vx: 500 }), ME, 0);
      draw(p, snap({}), 50, [700, 200]);
      reset(p, phase, 'classic');
      expect(p.me).toBeUndefined();

      const frozen = snap({ x: 1000, y: 100 }, [{ id: ME, x: 650, y: 200 }]);
      rebase(p, frozen, ME, 60);
      expect(view(p, frozen, 500, [100, 100])).toBe(frozen);
      expect(p.w.puck).toMatchObject({ x: 1000, y: 100 });
      expect(p.o).toEqual([0, 0]);

      // Next round: paddles respawned, puck served, same score; nothing slides.
      reset(p, 'play', 'classic');
      const served = snap({ x: W / 4, y: 450 }, [{ id: ME, x: 150, y: 450 }]);
      rebase(p, served, ME, 600);
      expect(p.me).toMatchObject({ x: 150, y: 450, tx: 150, ty: 450 });
      const d = draw(p, served, 600);
      expect(d.puck).toMatchObject({ x: W / 4, y: 450 });
      expect(d.me).toBe(p.me);
    },
  );

  it('moves only the own paddle in the countdown: puck, tick and obstacles stay on the snapshot', () => {
    const p = predict();
    reset(p, 'ready', 'ice');
    const obs = [
      { hits: 1, since: -1, angle: 0 },
      { hits: 0, since: -1, angle: 0 },
    ];
    // The served puck in the paddle's way: it stops against it, never pushes it.
    const s = { ...snap({ x: 500, y: 450 }), tick: 100, obs };
    rebase(p, s, ME, 0);
    const a = draw(p, s, 0.5 * DT, [800, 450]);
    expect(a.v.tick).toBe(100);
    for (let t = DT; t < 300; t += 16) {
      const d = draw(p, s, t, [800, 450]);
      expect(d.v.tick).toBe(100);
      expect(d.puck).toMatchObject({ x: 500, y: 450, vx: 0, vy: 0 });
      expect(d.v.obs).toEqual(obs);
    }
    expect(p.me).toMatchObject({ x: 500 - PUCK_R - PADDLE_R, y: 450 });
    expect(p.w.hit).toBe(-1);
    expect(p.w.live).toBe(false);
    // Another snapshot: the own paddle keeps its local course, the rest follows the host.
    const next = { ...snap({ x: 500, y: 450 }, [{ id: ME, x: 320, y: 450 }]), tick: 100, obs };
    rebase(p, next, ME, 300);
    expect(p.me).toMatchObject({ x: 500 - PUCK_R - PADDLE_R, y: 450 });
    expect(draw(p, next, 300 + 2 * DT, [300, 200]).me!.y).toBeLessThan(450);
    expect(p.w.puck).toMatchObject({ x: 500, y: 450 });

    // Play: the local world runs again.
    reset(p, 'play', 'ice');
    rebase(p, { ...next, puck: { x: 500, y: 450, vx: 600, vy: 0 } }, ME, 400);
    const d = draw(p, next, 400 + 4.5 * DT);
    expect(d.v.tick).toBeCloseTo(104.5, 9);
    expect(d.puck.x).toBeGreaterThan(510);
  });

  it('rebases the world tick on each snapshot and draws the fractional tick at now', () => {
    const p = predict();
    rebase(p, { ...snap({}, []), tick: 100 }, ME, 0);
    // The local tick runs a wrap ahead (see WRAP in predict.ts): the same obstacles.
    expect(p.w.tick).toBe(65536 + 100);
    const v = view(p, snap({}, []), 2.5 * DT)!;
    expect(p.w.tick).toBe(65536 + 102);
    expect(v.tick).toBeCloseTo(102.5, 9);

    // The u16 wrap: the arena repeats over it, so the local tick may run past 65535.
    rebase(p, { ...snap({}, []), tick: 65535 }, ME, 3 * DT);
    expect(view(p, snap({}, []), 4.25 * DT)!.tick).toBeCloseTo(65536.25, 9);
    expect(obstacles('ice', 65536.25)).toEqual(obstacles('ice', 0.25));
    rebase(p, { ...snap({}, []), tick: 3 }, ME, 7 * DT);
    expect(view(p, snap({}, []), 7 * DT)!.tick).toBe(3);

    // Frozen host: the snapshot as is, its tick included.
    reset(p, 'break', 'ice');
    const frozen = { ...snap({}, []), tick: 40 };
    rebase(p, frozen, ME, 8 * DT);
    expect(view(p, frozen, 9.5 * DT)).toBe(frozen);
  });

  it('bounces the local puck off the arena of the match and stamps each obstacle hit', () => {
    const [berg] = obstacles('ice', 0);
    // 20 units from the iceberg at 1000 units/s: contact in the 5th step, ~21 ms.
    const s = {
      ...snap({ x: berg.x - berg.r - PUCK_R - 20, y: berg.y, vx: 1000 }, []),
      live: true,
    };
    const p = predict();
    reset(p, 'play', 'ice');
    rebase(p, s, ME, 1000);
    expect(p.hits).toEqual([]);
    const v = view(p, s, 1050)!;
    expect(v.puck.vx).toBeLessThan(0);
    expect(Object.keys(p.hits)).toEqual(['0']);
    expect(p.hits[0]).toBeCloseTo(1000 + 5 * DT, 9);

    // A served puck nobody touched goes through, as on the host.
    const r = predict();
    reset(r, 'play', 'ice');
    rebase(r, { ...s, live: false }, ME, 1000);
    expect(view(r, s, 1050)!.puck.vx).toBeGreaterThan(0);
    expect(r.hits).toEqual([]);

    // The classic rink has nothing there.
    const q = predict();
    reset(q, 'play', 'classic');
    rebase(q, s, ME, 1000);
    expect(view(q, s, 1050)!.puck.vx).toBeGreaterThan(0);
    expect(q.hits).toEqual([]);
  });

  it('plays on the rink of the match message: scaled clamp, speeds, walls and obstacles', () => {
    const p = predict();
    reset(p, 'play', 'classic', 2, 5);
    expect(p.w).toMatchObject({ arena: 'classic', size: 2, count: 5 });
    // At x 1500 the own paddle is on the left half of a size-2 rink: team 0; past W, team 1.
    const s = snap({ x: W, y: H }, [
      { id: ME, x: 1500, y: 1500 },
      { id: OTHER, x: W + 600, y: 300 },
    ]);
    rebase(p, s, ME, 0);
    expect(p.me).toMatchObject({ team: 0 });
    expect(p.w.paddles.find(q => q.id == OTHER)).toMatchObject({ team: 1 });
    // 8 steps at twice the top speed.
    const a = draw(p, s, 8.5 * DT, [1500, 100]);
    expect(a.me!.y).toBeCloseTo(1500 - (8 * 2 * PADDLE_MAX_SPEED) / TICK_HZ);
    // Up to the scaled centre line and bottom wall.
    let b = a;
    for (let t = 10 * DT; t < 500; t += 16) {
      b = draw(p, s, t, [3000, 3000]);
    }
    expect(b.me).toMatchObject({ x: W - PADDLE_R, y: 2 * H - PADDLE_R });

    // The drawn puck keeps to the scaled boards, and may go past a line only in the scaled mouth.
    // (New scores: the puck jumps there.)
    rebase(p, snap({ x: 2 * W - 40, y: H + GOAL * 0.9, vx: 2000 }, [], [0, 1]), ME, 600);
    expect(draw(p, s, 620).puck.x).toBeGreaterThan(2 * W - PUCK_R);
    const y0 = 2 * H - PUCK_R - 12;
    rebase(p, snap({ x: 300, y: y0, vy: 2000 }, [], [0, 2]), ME, 700);
    const y = draw(p, s, 702).puck.y;
    expect(y).toBeGreaterThan(y0);
    expect(y).toBeLessThanOrEqual(2 * H - PUCK_R);
  });

  it('bounces off the scaled obstacles of the match, their hit times dropped on a new count', () => {
    const [berg] = obstacles('ice', 0, 2, 3);
    const s = {
      ...snap({ x: berg.x - berg.r - PUCK_R - 20, y: berg.y, vx: 2000 }, []),
      live: true,
    };
    const p = predict();
    reset(p, 'play', 'ice', 2, 3);
    rebase(p, s, ME, 1000);
    expect(view(p, s, 1050)!.puck.vx).toBeLessThan(0);
    expect(Object.keys(p.hits)).toEqual(['0']);
    reset(p, 'break', 'ice', 2, 3);
    expect(Object.keys(p.hits)).toEqual(['0']);
    reset(p, 'play', 'ice', Math.SQRT2, 4);
    expect(p.hits).toEqual([]);
  });

  it('bounces off the icebergs where the match seed puts them, hit times dropped on a new seed', () => {
    // A seed that moves an iceberg off its seed-0 place along its row: a puck 20 units short of
    // it, at 1000 units/s, meets it within 50 ms there, and nothing on the seed-0 rink.
    const clear = (x: number, y: number) =>
      obstacles('ice', 0).every(
        o =>
          o.x + o.r + PUCK_R < x || o.x - o.r - PUCK_R > x + 60 || Math.abs(o.y - y) > o.r + PUCK_R,
      );
    const [seed, i] = Array.from({ length: 200 }, (_, n) => [0, 1, 2, 3].map(k => [n + 1, k]))
      .flat()
      .find(([n, k]) => {
        const b = obstacles('ice', 0, 1, 7, n)[k];
        return clear(b.x - b.r - PUCK_R - 20, b.y);
      })!;
    const berg = obstacles('ice', 0, 1, 7, seed)[i];
    const s = {
      ...snap({ x: berg.x - berg.r - PUCK_R - 20, y: berg.y, vx: 1000 }, []),
      live: true,
    };
    const p = predict();
    reset(p, 'play', 'ice', 1, 7, seed);
    expect(p.w).toMatchObject({ arena: 'ice', size: 1, count: 7, seed });
    rebase(p, s, ME, 1000);
    expect(view(p, s, 1050)!.puck.vx).toBeLessThan(0);
    expect(Object.keys(p.hits)).toEqual([String(i)]);
    // Same seed (a refit): kept. Next round, another seed: the hit times and states go.
    reset(p, 'ready', 'ice', 1, 7, seed);
    expect(Object.keys(p.hits)).toEqual([String(i)]);
    reset(p, 'ready', 'ice', 1, 7, seed + 1);
    expect(p.hits).toEqual([]);
    expect(p.w.obs).toEqual([]);
    // Seed 0 (an older host): the fixed layout, nothing in the way.
    const q = predict();
    reset(q, 'play', 'ice');
    rebase(q, s, ME, 1000);
    expect(view(q, s, 1050)!.puck.vx).toBeGreaterThan(0);
    expect(q.hits).toEqual([]);
  });

  describe('breakable obstacles', () => {
    const [berg] = obstacles('ice', 0);
    const intact = { hits: 0, since: -1, angle: 0 };
    /** A live puck 20 units from the first iceberg at 1000 units/s: contact in the 5th step. */
    const at = (obs: Snapshot['obs'], tick = 0): Snapshot => ({
      ...snap({ x: berg.x - berg.r - PUCK_R - 20, y: berg.y, vx: 1000 }, []),
      live: true,
      tick,
      obs,
    });
    const ice = () => {
      const p = predict();
      reset(p, 'play', 'ice');
      return p;
    };

    it('lets the local puck through an obstacle the host removed', () => {
      for (const since of [0, RESPAWN - 300]) {
        const p = ice();
        const s = at([{ hits: ICEBERG_HP, since, angle: 0 }, ...Array(6).fill(intact)]);
        rebase(p, s, ME, 1000);
        // Only the drag slowed it.
        expect(view(p, s, 1050)!.puck).toMatchObject({ y: berg.y, vy: 0 });
        expect(p.w.puck.vx).toBeGreaterThan(980);
        expect(p.hits).toEqual([]);
      }
    });

    it('bounces the local puck off an obstacle in play but leaves its damage to the host', () => {
      const p = ice();
      const s = at([{ hits: ICEBERG_HP - 1, since: -1, angle: 2 }, ...Array(6).fill(intact)]);
      rebase(p, s, ME, 1000);
      const v = view(p, s, 1050)!;
      expect(v.puck.vx).toBeLessThan(0);
      expect(Object.keys(p.hits)).toEqual(['0']);
      expect(p.w.obs[0]).toEqual({ hits: ICEBERG_HP - 1, gone: -1, angle: 2 });
      expect(v.obs![0]).toEqual({ hits: ICEBERG_HP - 1, since: -1, angle: 2 });

      // The host broke it on that hit: the next snapshot says so, and the puck goes through next time.
      const gone = at([{ hits: ICEBERG_HP, since: 3, angle: 0 }, ...Array(6).fill(intact)]);
      rebase(p, gone, ME, 1100);
      expect(view(p, gone, 1150)!.puck.vx).toBeGreaterThan(0);
    });

    it('draws the host removals with since counted up to now, across the tick wrap', () => {
      const p = ice();
      // Removed 100 ticks ago, the host tick just past the u16 wrap.
      const s = at([{ hits: 1, since: 100, angle: 1 }, ...Array(6).fill(intact)], 2);
      rebase(p, s, ME, 1000);
      const [o] = view(p, s, 1000 + 2.5 * DT)!.obs!;
      expect(o).toMatchObject({ hits: 1, angle: 1 });
      expect(o.since).toBeCloseTo(102.5, 9);
      expect(view(p, s, 1000 + 2.5 * DT)!.obs![1]).toEqual(intact);
      // The next snapshot agrees: no jump.
      const t = at([{ hits: 1, since: 104, angle: 1 }, ...Array(6).fill(intact)], 6);
      rebase(p, t, ME, 1000 + 4 * DT);
      expect(view(p, t, 1000 + 4.5 * DT)!.obs![0].since).toBeCloseTo(104.5, 9);
      // Not reached the iceberg yet: the host keeps the puck, nothing held.
      expect(p.w.puck.vx).toBe(1000);
    });

    it('brings an obstacle back on the tick its RESPAWN is up, as the host does', () => {
      const p = ice();
      const s = at([{ hits: 1, since: RESPAWN - 3, angle: 1 }, ...Array(6).fill(intact)], 50);
      rebase(p, s, ME, 1000);
      expect(view(p, s, 1000 + 2.5 * DT)!.obs![0].since).toBeCloseTo(RESPAWN - 0.5, 9);
      expect(view(p, s, 1000 + 3 * DT)!.obs![0]).toEqual({ hits: 0, since: -1, angle: 1 });
      // Back in play before the puck gets there: it bounces.
      expect(view(p, s, 1050)!.puck.vx).toBeLessThan(0);
    });

    it('takes the host obstacles even from a snapshot that misses our hit', () => {
      const p = ice();
      rebase(p, at(Array(7).fill(intact)), ME, 0);
      // An own hit: the puck comes back toward us...
      rebase(
        p,
        { ...snap({ x: 420, vx: -2000 }, [{ id: ME, x: 300, y: 450 }]), live: true },
        ME,
        0,
      );
      draw(p, snap({}), 46);
      expect(p.hold).toBeGreaterThan(46);
      // ...while the host, a step behind, still has it going in, and an obstacle gone.
      const late = {
        ...snap({ x: 380, vx: -1900 }, [{ id: ME, x: 300, y: 450 }]),
        obs: [intact, { hits: 1, since: 7, angle: 0 }, ...Array(5).fill(intact)],
      };
      rebase(p, late, ME, 50);
      expect(p.w.puck.vx).toBeGreaterThan(0);
      expect(view(p, late, 50)!.obs![1]).toMatchObject({ hits: 1 });
      expect(view(p, late, 50)!.obs![1].since).toBeGreaterThanOrEqual(7);
    });

    it('switches scenes between rounds, ice, sea, desert: hit times and states go, the new obstacles bounce', () => {
      // Round 1 on ice: the first iceberg hit, a penguin gone.
      const p = ice();
      rebase(
        p,
        at([intact, intact, intact, intact, { hits: 1, since: 5, angle: 0 }, intact, intact]),
        ME,
        1000,
      );
      view(p, at([]), 1050);
      expect(Object.keys(p.hits)).toEqual(['0']);
      // The break keeps them on screen; round 2 at sea, same rink: they go with the ice.
      reset(p, 'break', 'ice');
      expect(Object.keys(p.hits)).toEqual(['0']);
      expect(p.w.obs).toHaveLength(7);
      reset(p, 'ready', 'sea');
      expect(p.w).toMatchObject({ arena: 'sea', size: 1, count: 7, obs: [] });
      expect(p.hits).toEqual([]);
      // In play: the first vortex sucks the local puck down, the centre shark eats it.
      reset(p, 'play', 'sea');
      const [vortex] = obstacles('sea', 0);
      const s = {
        ...snap({ x: vortex.x - vortex.r - PUCK_R - 20, y: vortex.y, vx: 1000 }, []),
        live: true,
        obs: Array(7).fill(intact),
      };
      rebase(p, s, ME, 2000);
      expect(view(p, s, 2050)!.held).toBe(0);
      expect(Object.keys(p.hits)).toEqual(['0']);
      const shark = obstacles('sea', 512)[5];
      const m = {
        ...snap({ x: shark.x, y: shark.y + shark.r + PUCK_R + 10, vy: -1000 }, []),
        live: true,
        tick: 500,
        obs: Array(7).fill(intact),
      };
      rebase(p, m, ME, 3000);
      expect(view(p, m, 3000 + 30 * DT)!.held).toBe(5);
      expect(Object.keys(p.hits)).toEqual(['0', '5']);
      // Round 3 in the desert, whirlwinds placed by the round's seed: the sea's hit times go too.
      reset(p, 'break', 'sea');
      reset(p, 'ready', 'desert', 1, 7, 99);
      expect(p.w).toMatchObject({ arena: 'desert', size: 1, count: 7, seed: 99, obs: [] });
      expect(p.hits).toEqual([]);
      // In play: the first whirlwind catches the local puck as on the host, turns it and flings it.
      reset(p, 'play', 'desert', 1, 7, 99);
      const [wind] = obstacles('desert', 0, 1, 7, 99);
      expect(wind.kind).toBe('whirlwind');
      const d = {
        ...snap({ x: wind.x - wind.r - PUCK_R - 20, y: wind.y + 10, vx: 1000, vy: 50 }, []),
        live: true,
        tick: 300,
        obs: Array(7).fill(intact),
      };
      rebase(p, d, ME, 4000);
      const host = createWorld('desert', 1, 7, 99);
      Object.assign(host, { tick: d.tick, live: true });
      Object.assign(host.puck, d.puck);
      let hit = -1;
      let held = 0;
      let free = false;
      for (let i = 1; i <= 400; i++) {
        const was = host.held;
        step(host, DT / 1000);
        free ||= was == 0 && host.held < 0;
        view(p, d, 4000 + i * DT + 0.5);
        if (host.bumps.includes(0) && hit < 0) {
          hit = i;
          expect(Object.keys(p.hits)).toEqual(['0']);
        }
        held += +(host.held == 0);
        expect([p.w.held, p.w.left]).toEqual([host.held, host.left]);
        for (const k of ['x', 'y', 'vx', 'vy'] as const) {
          expect(p.w.puck[k]).toBeCloseTo(host.puck[k], 6);
        }
      }
      // Caught, held for its draw, let go: the same everywhere.
      expect(hit).toBeGreaterThan(0);
      expect(held).toBeGreaterThan(HOLD * TICK_HZ - 1);
      expect(free).toBe(true);
      expect(host.obs[0].hits).toBeGreaterThanOrEqual(1);
      expect(p.w.obs[0].hits).toBe(0);
      // Round 4 back on ice: the desert's hit times go too.
      reset(p, 'ready', 'ice');
      expect(p.hits).toEqual([]);
    });

    it("takes the whirlwind's hold from each snapshot: turns the puck on, lets it go when told", () => {
      const p = predict();
      reset(p, 'play', 'desert');
      const [wind] = obstacles('desert', 0);
      // The host has it in the first whirlwind's eye, 0.3 s to go.
      const s = {
        ...snap({ x: wind.x, y: wind.y - wind.r + PUCK_R, vx: 600, vy: 0 }, []),
        live: true,
        held: 0,
        left: 0.3,
        obs: Array(7).fill(intact),
      };
      rebase(p, s, ME, 1000);
      expect([p.w.held, p.w.left]).toEqual([0, 0.3]);
      // It turns there, out of the way of nothing, until the time runs out.
      for (let t = 1010; t < 1290; t += 10) {
        const k = view(p, s, t)!.puck;
        expect(Math.hypot(k.x - wind.x, k.y - wind.y)).toBeLessThanOrEqual(wind.r + PUCK_R + 1);
      }
      view(p, s, 1310);
      expect(p.w.held).toBe(-1);
      expect(Math.hypot(p.w.puck.vx, p.w.puck.vy)).toBeGreaterThan(1300);
      // A snapshot that says it is free frees it at once.
      rebase(p, { ...s, held: -1, left: 0, tick: 2 }, ME, 1400);
      expect(p.w.held).toBe(-1);
      rebase(p, { ...s, tick: 4 }, ME, 1500);
      expect(p.w.held).toBe(0);
      rebase(p, { ...s, held: undefined, left: undefined, tick: 6 }, ME, 1600);
      expect([p.w.held, p.w.left]).toEqual([-1, 0]);
    });

    it('forgets the obstacle states on a new count until the next snapshot', () => {
      const p = ice();
      rebase(p, at([{ hits: 1, since: 5, angle: 0 }, ...Array(6).fill(intact)]), ME, 0);
      reset(p, 'play', 'ice', 1, 7);
      expect(p.w.obs).toHaveLength(7);
      reset(p, 'play', 'ice', Math.SQRT2, 3);
      expect(p.w.obs).toEqual([]);
    });
  });
});
