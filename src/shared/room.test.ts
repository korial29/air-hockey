import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_NAME, MAX_PLAYERS, MAX_SIZE, PADDLE_R, SNAP_EVERY, TICK_HZ } from './constants';
import { decodeSnapshot, encodeInput } from './protocol';
import type { ServerText } from './protocol';
import { spawnPoint } from './physics';
import { Room } from './room';
import type { Arena, Conn, PlayerInfo, Team, World } from './types';

// The room is tested against a fake physics: paddles jump to their target (in step and in the
// countdown's skate), the toucher, the goal outcome and the obstacles broken by the next step are
// driven by the test.
// New worlds start at tick `tick0` and record their arena, geometry and seed in `arenas`, `rinks`
// and `seeds`.
// Spawn points and the input clamp scale with the size like the real ones.
const physics = vi.hoisted(() => ({
  goal: -1 as -1 | 0 | 1,
  hit: -1,
  /** Obstacle indices the next step breaks: one more hit, removed on the second. */
  breaks: [] as number[],
  steps: 0,
  skates: 0,
  /** When set, hit and goal go to the table of this paddle id only. */
  at: undefined as number | undefined,
  tick0: 0,
  arenas: [] as string[],
  rinks: [] as [number, number][],
  seeds: [] as number[],
}));

vi.mock('./physics', () => ({
  createWorld: (arena: Arena, size = 1, count = 7, seed = 0): World => ({
    arena: (physics.arenas.push(arena), physics.rinks.push([size, count]), arena),
    size,
    count,
    seed: (physics.seeds.push(seed), seed),
    tick: physics.tick0,
    bumps: [],
    live: false,
    held: -1,
    left: 0,
    obs: Array.from({ length: count }, () => ({ hits: 0, gone: -1, angle: 0 })),
    puck: { x: 800, y: 450, vx: 0, vy: 0 },
    paddles: [],
    score: [0, 0],
    hit: -1,
  }),
  clampPaddle: vi.fn((team: Team, x: number, y: number, size = 1) => [
    team ? Math.max(800 * size, x) : Math.min(800 * size, x),
    y,
  ]),
  spawnPoint: vi.fn((team: Team, n: number, size = 1) => [
    (team ? 1200 : 400) * size,
    (100 + 100 * n) * size,
  ]),
  // Where the world's obstacles stand: spawn points skip what they cover.
  standing: (w: World) => [{ kind: 'iceberg', x: w.tick, y: w.seed, r: 1, vx: 0, vy: 0 }],
  skate: (w: World) => {
    physics.skates++;
    w.paddles.forEach(p => {
      p.x = p.tx;
      p.y = p.ty;
    });
  },
  step: (w: World): Team | -1 => {
    physics.steps++;
    w.tick++;
    if (physics.at !== undefined && !w.paddles.some(p => p.id === physics.at)) {
      w.hit = -1;
      return -1;
    }
    physics.breaks.forEach(i => {
      const o = w.obs[i];
      o.angle = 1.5;
      if (++o.hits > 1) {
        o.gone = w.tick;
      }
    });
    physics.breaks = [];
    w.hit = physics.hit;
    physics.hit = -1;
    // As in physics: a touch puts the puck in play, a goal serves it again.
    w.live ||= w.hit !== -1;
    w.paddles.forEach(p => {
      p.x = p.tx;
      p.y = p.ty;
    });
    const goal = physics.goal;
    physics.goal = -1;
    if (goal !== -1) {
      w.score[goal]++;
      w.live = false;
    }
    return goal;
  },
}));

interface FakeConn extends Conn {
  sent: (string | ArrayBuffer)[];
}

const fakeConn = (): FakeConn => {
  const sent: (string | ArrayBuffer)[] = [];
  return { sent, send: data => sent.push(data) };
};

const texts = (c: FakeConn): ServerText[] =>
  c.sent.filter(d => typeof d === 'string').map(d => JSON.parse(d));

const binaries = (c: FakeConn): ArrayBuffer[] => c.sent.filter(d => typeof d !== 'string');

const lastRoster = (c: FakeConn) => {
  const r = texts(c)
    .filter(m => m.t === 'roster')
    .pop();
  if (!r || r.t !== 'roster') {
    throw new Error('no roster');
  }
  return r;
};

const join = (room: Room, name: unknown = 'p'): FakeConn => {
  const c = fakeConn();
  room.connect(c);
  room.receive(c, JSON.stringify({ t: 'join', name }));
  return c;
};

const me = (c: FakeConn): PlayerInfo => {
  const r = lastRoster(c);
  return r.players.find(p => p.id === r.you)!;
};

describe('Room', () => {
  let room: Room;

  beforeEach(() => {
    Object.assign(physics, {
      goal: -1,
      hit: -1,
      breaks: [],
      tick0: 0,
      arenas: [],
      rinks: [],
      seeds: [],
    });
    room = new Room({ obstacles: true });
  });

  afterEach(() => {
    room.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends nothing before join, then the roster with the joiner id', () => {
    const a = fakeConn();
    room.connect(a);
    expect(a.sent).toEqual([]);
    room.receive(a, JSON.stringify({ t: 'join', name: 'Ann' }));
    expect(room.size).toBe(1);
    expect(texts(a)).toEqual([
      { t: 'roster', you: 0, players: [{ id: 0, name: 'Ann', color: 'hsl(0 80% 55%)', team: 0 }] },
      {
        t: 'match',
        phase: 'wait',
        round: 0,
        wins: [0, 0],
        arena: 'ice',
        size: MAX_SIZE,
        count: 3,
        seed: physics.seeds[0],
        goals: 3,
        rounds: 3,
      },
    ]);
    expect(physics.seeds).toEqual([expect.any(Number)]);

    const b = join(room, 'Bob');
    expect(lastRoster(a)).toEqual({ ...lastRoster(b), you: 0 });
    expect(lastRoster(b).you).toBe(1);
    expect(lastRoster(b).players.map(p => p.name)).toEqual(['Ann', 'Bob']);
  });

  it('keeps the obstacles off the rink unless the rules want them, the scene kept', () => {
    room.stop();
    room = new Room();
    const a = join(room, 'Ann');
    expect(texts(a).at(-1)).toMatchObject({ arena: 'ice', count: 0, goals: 3 });
  });

  it('ignores frames before join, a second join, junk and unknown conns', () => {
    const a = fakeConn();
    room.connect(a);
    room.receive(a, encodeInput(10, 10));
    room.receive(a, 'not json');
    room.receive(a, JSON.stringify({ t: 'other' }));
    expect(a.sent).toEqual([]);

    room.receive(a, JSON.stringify({ t: 'join', name: 'first' }));
    room.receive(a, JSON.stringify({ t: 'join', name: 'second' }));
    expect(texts(a)).toHaveLength(2);
    expect(me(a).name).toBe('first');

    const stranger = fakeConn();
    room.receive(stranger, JSON.stringify({ t: 'join', name: 'x' }));
    expect(stranger.sent).toEqual([]);
    expect(room.size).toBe(1);
  });

  it.each([
    ['  Ann   \t\n Lee  ', 'Ann Lee'],
    ['\u0007Bell\u0000', 'Bell'],
    ['x'.repeat(40), 'x'.repeat(MAX_NAME)],
    ['   ', 'Player 0'],
    ['\u0001\u0002', 'Player 0'],
    [42, 'Player 0'],
    [null, 'Player 0'],
  ])('sanitises the name %j', (raw, name) => {
    expect(me(join(room, raw)).name).toBe(name);
  });

  it('suffixes a name a present player already has, within MAX_NAME', () => {
    const names = ['Ann', 'Ann', 'Ann', 'Ann 2', 'x'.repeat(40), 'x'.repeat(16), '   ', 'Player 6'];
    const conns = names.map(n => join(room, n));
    expect(conns.map(c => me(c).name)).toEqual([
      'Ann',
      'Ann 2',
      'Ann 3',
      'Ann 2 2',
      'x'.repeat(MAX_NAME),
      `${'x'.repeat(MAX_NAME - 2)} 2`,
      'Player 6',
      'Player 6 2',
    ]);
    // A free name is free again: the leaver's is reused, nobody else is renamed.
    room.disconnect(conns[1]);
    expect(me(join(room, 'Ann')).name).toBe('Ann 2');
    expect(me(conns[2]).name).toBe('Ann 3');
  });

  it('cuts the base so the suffix fits, never leaving a double space', () => {
    const names = Array.from({ length: 10 }, () => me(join(room, 'abcdefghijklm no')).name);
    expect(names.slice(0, 3)).toEqual(['abcdefghijklm no', 'abcdefghijklm 2', 'abcdefghijklm 3']);
    expect(names.at(-1)).toBe('abcdefghijklm 10');
    expect(names.every(n => n.length <= MAX_NAME)).toBe(true);
  });

  it('answers full past MAX_PLAYERS', () => {
    for (let i = 0; i < MAX_PLAYERS; i++) {
      join(room);
    }
    const late = join(room);
    expect(texts(late)).toEqual([{ t: 'full' }]);
    expect(room.size).toBe(MAX_PLAYERS);
  });

  it('gives unique colours and reuses freed ids and colours', () => {
    const conns = Array.from({ length: MAX_PLAYERS }, () => join(room));
    const players = lastRoster(conns[0]).players;
    expect(players.map(p => p.id)).toEqual([...Array(MAX_PLAYERS).keys()]);
    expect(new Set(players.map(p => p.color)).size).toBe(MAX_PLAYERS);

    const freed = me(conns[3]);
    room.disconnect(conns[3]);
    const back = me(join(room));
    expect(back.id).toBe(freed.id);
    expect(back.color).toBe(freed.color);
  });

  it('balances teams and spawns at the next spot of the team', () => {
    const conns = Array.from({ length: 4 }, () => join(room));
    expect(conns.map(c => me(c).team)).toEqual([0, 1, 0, 1]);

    room.disconnect(conns[1]);
    const c = join(room);
    expect(me(c).team).toBe(1);

    for (let i = 0; i < SNAP_EVERY; i++) {
      room.tick();
    }
    const snap = decodeSnapshot(binaries(c).at(-1)!)!;
    // Team 1 had one paddle left, so the newcomer takes spot #1 of team 1, on the rink of 4
    // players (the puck is still waiting at its serve spot: same size, fewer obstacles).
    const at = (v: number) => Math.round(v * MAX_SIZE * 16) / 16;
    expect(snap.paddles.find(p => p.id === me(c).id)).toMatchObject({ x: at(1200), y: at(200) });
    // Every spot off the obstacles where they stand: on joining, and on the new rink.
    for (const [, , , obs] of vi.mocked(spawnPoint).mock.calls) {
      expect(obs).toEqual([expect.objectContaining({ kind: 'iceberg' })]);
    }
  });

  it('answers a ping with a pong to that player only, not before the join', () => {
    const a = join(room, 'a');
    const b = join(room, 'b');
    const ghost = fakeConn();
    room.connect(ghost);
    room.receive(ghost, JSON.stringify({ t: 'ping', n: 1 }));
    expect(ghost.sent).toHaveLength(0);
    const before = b.sent.length;
    room.receive(a, JSON.stringify({ t: 'ping', n: 1234.5 }));
    room.receive(a, JSON.stringify({ t: 'ping', n: 'x' }));
    expect(texts(a).at(-1)).toEqual({ t: 'pong', n: 1234.5 });
    expect(texts(a).filter(m => m.t === 'pong')).toHaveLength(1);
    expect(b.sent).toHaveLength(before);
  });

  it('sends the roster again on leave, and nothing to the leaver', () => {
    const a = join(room, 'a');
    const b = join(room, 'b');
    const before = b.sent.length;
    room.disconnect(b);
    expect(b.sent).toHaveLength(before);
    expect(lastRoster(a).players.map(p => p.name)).toEqual(['a']);
    expect(room.size).toBe(1);
    // Unknown and non-joined conns leave silently.
    const ghost = fakeConn();
    room.connect(ghost);
    room.disconnect(ghost);
    room.disconnect(fakeConn());
    expect(texts(a).filter(m => m.t === 'roster')).toHaveLength(3);
  });

  it('clamps inputs to the team half, for a mallet among obstacles', async () => {
    const { clampPaddle } = await import('./physics');
    const a = join(room);
    room.receive(a, encodeInput(2500, 300));
    expect(clampPaddle).toHaveBeenLastCalledWith(0, 2500, 300, MAX_SIZE, PADDLE_R);
    for (let i = 0; i < SNAP_EVERY; i++) {
      room.tick();
    }
    expect(decodeSnapshot(binaries(a)[0])!.paddles).toEqual([{ id: 0, x: 1600, y: 300 }]);

    room.receive(a, new ArrayBuffer(3));
    expect(clampPaddle).toHaveBeenCalledTimes(1);
  });

  it('sends one snapshot buffer to everyone every SNAP_EVERY ticks', () => {
    // No countdown: the world tick runs from the first tick.
    room = new Room({ obstacles: true, readySec: 0 });
    const a = join(room);
    const b = join(room);
    const c = fakeConn();
    room.connect(c);
    for (let i = 0; i < SNAP_EVERY - 1; i++) {
      room.tick();
    }
    expect(binaries(a)).toEqual([]);
    room.tick();
    expect(binaries(a)).toHaveLength(1);
    expect(binaries(b)[0]).toBe(binaries(a)[0]);
    expect(c.sent).toEqual([]);
    const snap = decodeSnapshot(binaries(a)[0])!;
    expect(snap.tick).toBe(SNAP_EVERY);
    expect(snap.paddles.map(p => p.id)).toEqual([0, 1]);

    for (let i = 0; i < SNAP_EVERY * 2; i++) {
      room.tick();
    }
    expect(binaries(a)).toHaveLength(3);
  });

  it('broadcasts goals and resets the score once the room empties', () => {
    room = new Room({ obstacles: true, readySec: 0 });
    const a = join(room);
    const b = join(room);
    physics.goal = 1;
    room.tick();
    const goal = { t: 'goal', team: 1, score: [0, 1] };
    expect(texts(a).at(-1)).toEqual(goal);
    expect(texts(b).at(-1)).toEqual(goal);

    room.disconnect(a);
    room.disconnect(b);
    const c = join(room);
    for (let i = 0; i < SNAP_EVERY; i++) {
      room.tick();
    }
    const snap = decodeSnapshot(binaries(c)[0])!;
    expect(snap.score).toEqual([0, 0]);
    expect(snap.tick).toBe(SNAP_EVERY);
  });

  it('plays on the arena of its rules and tells it in the match message', () => {
    expect(physics.arenas).toEqual(['ice']);
    room = new Room({ obstacles: true, arena: 'classic' });
    const a = join(room);
    expect(texts(a).at(-1)).toMatchObject({ t: 'match', phase: 'wait', arena: 'classic' });
    // Round start (on the same rink of 3 obstacles), a leave and the last one out: fresh worlds,
    // same arena.
    const b = join(room);
    expect(texts(a).at(-1)).toMatchObject({ t: 'match', phase: 'ready', arena: 'classic' });
    room.disconnect(a);
    room.disconnect(b);
    expect(physics.arenas).toEqual(['ice', ...Array(3).fill('classic')]);
  });

  it('stamps snapshots with the world tick, 16 bits on the wire: obstacles wrap with it', () => {
    physics.tick0 = 65530;
    room = new Room({ obstacles: true });
    const a = join(room);
    const ticks = () =>
      Array.from({ length: 3 }, () => {
        for (let i = 0; i < SNAP_EVERY; i++) {
          room.tick();
        }
        return decodeSnapshot(binaries(a).at(-1)!)!.tick;
      });
    expect(ticks()).toEqual([65534, 2, 6]);
  });

  it('sends the obstacle states in every snapshot, removal as ticks since, the wrap survived', () => {
    physics.tick0 = 65530;
    room = new Room({ obstacles: true });
    const a = join(room);
    const obs = () => decodeSnapshot(binaries(a).at(-1)!)!.obs!.map(o => [o.hits, o.since]);
    for (let i = 0; i < SNAP_EVERY; i++) {
      room.tick();
    }
    expect(obs()).toEqual(Array(3).fill([0, -1]));
    // Obstacle 1: one hit, then removed at tick 65536 (0 on the wire).
    physics.breaks = [1];
    room.tick();
    physics.breaks = [1];
    room.tick();
    room.tick();
    room.tick();
    expect(decodeSnapshot(binaries(a).at(-1)!)!.tick).toBe(2);
    expect(obs()).toEqual([
      [0, -1],
      [2, 2],
      [0, -1],
    ]);
    expect(decodeSnapshot(binaries(a).at(-1)!)!.obs![1].angle).toBeCloseTo(1.5, 1);
    for (let i = 0; i < SNAP_EVERY; i++) {
      room.tick();
    }
    expect(obs()[1]).toEqual([2, 6]);
  });

  it('does no work while empty', () => {
    const c = fakeConn();
    room.connect(c);
    for (let i = 0; i < SNAP_EVERY * 2; i++) {
      room.tick();
    }
    expect(c.sent).toEqual([]);
  });

  describe('timer', () => {
    let now = 0;
    const dt = 1000 / TICK_HZ;

    beforeEach(() => {
      now = 0;
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      vi.spyOn(performance, 'now').mockImplementation(() => now);
    });

    const elapse = (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(Math.ceil(dt));
    };

    it('ticks at TICK_HZ whatever the timer jitter', () => {
      const a = join(room);
      room.start();
      // 3 callbacks that land late or early: 4 ticks worth of time in total.
      elapse(dt * 1.5);
      elapse(dt * 0.6);
      elapse(dt * 2);
      expect(binaries(a)).toHaveLength(4 / SNAP_EVERY);
      expect(decodeSnapshot(binaries(a).at(-1)!)!.tick).toBe(4);
    });

    it('caps the catch-up after a stall', () => {
      const a = join(room);
      room.start();
      elapse(5001);
      // 20 ticks replayed at most.
      expect(binaries(a)).toHaveLength(Math.floor(20 / SNAP_EVERY));
      elapse(dt * 4);
      expect(decodeSnapshot(binaries(a).at(-1)!)!.tick).toBe(24);
    });

    it('starts and stops idempotently', () => {
      room.start();
      room.start();
      expect(vi.getTimerCount()).toBe(1);
      room.stop();
      room.stop();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('Room tournament', () => {
  // A round is 2 goals after a countdown of 12 ticks, a break 6 ticks, the final ranking 12 ticks.
  // One table whatever the players: the tables have their own tests (Room tables).
  const READY = 12;
  const BREAK = 6;
  const RULES = {
    table: 16,
    goals: 2,
    readySec: READY / TICK_HZ,
    breakSec: BREAK / TICK_HZ,
    endSec: 12 / TICK_HZ,
  };
  /** What a match message in 'ready' says is left after `ticks` ticks of countdown. */
  const left = (ticks: number) => Math.round(((READY - ticks) * 1000) / TICK_HZ);
  let room: Room;

  beforeEach(() => {
    Object.assign(physics, {
      goal: -1,
      hit: -1,
      breaks: [],
      steps: 0,
      skates: 0,
      tick0: 0,
      rinks: [],
      seeds: [],
    });
    room = new Room({ ...RULES, obstacles: true });
  });

  const matches = (c: FakeConn) => texts(c).filter(m => m.t === 'match');
  const lastMatch = (c: FakeConn) => {
    const m = matches(c).pop();
    if (m?.t !== 'match') {
      throw new Error('no match message');
    }
    return m;
  };
  const ticks = (n: number) => {
    for (let i = 0; i < n; i++) {
      room.tick();
    }
  };
  /** One step where paddle `id` touches the puck, and team `goal` maybe scores. */
  const touch = (id: number, goal: -1 | Team = -1) => {
    Object.assign(physics, { hit: id, goal });
    room.tick();
  };
  const goal = (team: Team) => touch(-1, team);
  /** Through the countdown of a round that just started. */
  const start = () => ticks(READY);
  /** Through the break and the countdown of the next round. */
  const nextRound = () => ticks(BREAK + READY);
  /** Team t scores until a break or end message reaches c (a rink refit on a serve does not count). */
  const winRound = (c: FakeConn, t: Team) => {
    const n = matches(c).length;
    while (
      !matches(c)
        .slice(n)
        .some(m => m.phase === 'break' || m.phase === 'end')
    ) {
      goal(t);
    }
    return lastMatch(c);
  };
  const line = (c: FakeConn, name: string) => lastMatch(c).ranking!.find(r => r.name === name)!;
  const snap = (c: FakeConn) => {
    ticks(SNAP_EVERY);
    return decodeSnapshot(binaries(c).at(-1)!)!;
  };

  it('waits for one player per team, then starts round 1 with the newcomer told right after his roster', () => {
    const a = join(room, 'A');
    expect(lastMatch(a)).toMatchObject({ t: 'match', phase: 'wait', round: 0, wins: [0, 0] });
    // Free play: touches and goals count for nobody.
    touch(0, 1);
    expect(snap(a).score).toEqual([0, 1]);

    const b = join(room, 'B');
    const ready = { t: 'match', phase: 'ready', round: 1, wins: [0, 0], left: left(0) };
    expect(texts(b).map(m => m.t)).toEqual(['roster', 'match']);
    expect(lastMatch(b)).toMatchObject(ready);
    expect(lastMatch(a)).toMatchObject(ready);
    start();
    expect(lastMatch(a)).toMatchObject({ phase: 'play', round: 1 });
    expect(lastMatch(a).left).toBeUndefined();
    // Round start: 0-0, paddles back on their spawn points.
    expect(snap(a)).toMatchObject({
      score: [0, 0],
      paddles: [
        { x: 800, y: 200 },
        { x: 2400, y: 200 },
      ],
    });

    expect(winRound(a, 0).ranking!.map(r => [r.name, r.points])).toEqual([
      ['A', 10],
      ['B', 0],
    ]);
  });

  describe('countdown', () => {
    it('opens round 1 and round 2 with readySec of ready: paddles move, puck and tick wait', () => {
      const a = join(room, 'A');
      join(room, 'B');
      for (const round of [1, 2]) {
        expect(lastMatch(a)).toMatchObject({ phase: 'ready', round, left: left(0) });
        const steps = physics.steps;
        const skates = physics.skates;
        const tick = snap(a).tick;
        room.receive(a, encodeInput(300, 300));
        // 2 · SNAP_EVERY ticks in: still counting, no physics step, only the paddles moved.
        expect(READY).toBeGreaterThan(2 * SNAP_EVERY);
        const s = snap(a);
        expect(lastMatch(a).phase).toBe('ready');
        expect(physics.steps).toBe(steps);
        expect(physics.skates).toBe(skates + 2 * SNAP_EVERY);
        expect(s.tick).toBe(tick);
        expect(s.puck).toEqual({ x: 800, y: 450, vx: 0, vy: 0 });
        expect(s.paddles[0]).toMatchObject({ x: 300, y: 300 });
        ticks(READY - 2 * SNAP_EVERY - 1);
        expect(lastMatch(a).phase).toBe('ready');
        room.tick();
        expect(lastMatch(a)).toMatchObject({ phase: 'play', round });
        expect(lastMatch(a).left).toBeUndefined();
        // Play starts where the paddles got to, the world tick runs again.
        const p = snap(a);
        expect(p.tick).toBe(tick + SNAP_EVERY);
        expect(p.paddles[0]).toMatchObject({ x: 300, y: 300 });
        expect(physics.steps).toBe(steps + SNAP_EVERY);
        if (round == 1) {
          winRound(a, 0);
          ticks(BREAK);
        }
      }
    });

    it('scores nothing and counts no hit before play', () => {
      const a = join(room, 'A');
      join(room, 'B');
      // The fake physics would score and credit A on the next step: none comes in the countdown.
      Object.assign(physics, { goal: 0, hit: 0 });
      ticks(READY - 1);
      expect(texts(a).some(m => m.t === 'goal')).toBe(false);
      expect(physics.steps).toBe(0);
      Object.assign(physics, { goal: -1, hit: -1 });
      room.tick();
      expect(snap(a).score).toEqual([0, 0]);
      goal(1);
      goal(1);
      expect(line(a, 'A')).toMatchObject({ hits: 0, goals: 0, points: 0 });
    });

    it('tells a joiner mid-countdown the time left, and a refit keeps the countdown', () => {
      const a = join(room, 'A');
      ['B', 'B2', 'B3', 'B4'].forEach(name => join(room, name));
      ticks(2);
      // A sixth player calls for fewer obstacles: refit, told to everyone with the time left.
      const c = join(room, 'C');
      const z = MAX_SIZE;
      expect(lastMatch(c)).toMatchObject({ phase: 'ready', round: 1, left: left(2) });
      expect(lastMatch(a)).toMatchObject({ phase: 'ready', size: z, count: 2, left: left(2) });
      expect(snap(c).paddles.map(p => p.x)).toEqual(
        [400, 1200, 400, 1200, 400, 1200].map(x => Math.round(x * z * 16) / 16),
      );
      // So does a leave.
      room.disconnect(c);
      expect(lastMatch(a)).toMatchObject({
        phase: 'ready',
        size: MAX_SIZE,
        count: 3,
        left: left(2 + SNAP_EVERY),
      });
      ticks(READY - 2 - SNAP_EVERY - 1);
      expect(lastMatch(a).phase).toBe('ready');
      room.tick();
      expect(lastMatch(a).phase).toBe('play');
    });

    it('tells a joiner the time left when the rink stays as it is', () => {
      // From 12 players on the rink is the biggest, with no obstacles: the 13th changes nothing.
      const conns = Array.from({ length: 12 }, (_, i) => join(room, `P${i}`));
      ticks(3);
      const n = matches(conns[0]).length;
      const late = join(room, 'late');
      expect(matches(conns[0])).toHaveLength(n);
      expect(texts(late).map(m => m.t)).toEqual(['roster', 'match']);
      expect(lastMatch(late)).toMatchObject({
        phase: 'ready',
        size: MAX_SIZE,
        count: 0,
        left: left(3),
      });
    });

    it('skips the countdown at readySec 0', () => {
      room = new Room({ ...RULES, obstacles: true, readySec: 0 });
      const a = join(room, 'A');
      join(room, 'B');
      expect(matches(a).map(m => m.phase)).toEqual(['wait', 'play']);
    });
  });

  it('places the icebergs anew at each round start and while waiting, kept within a round', () => {
    // Seeds as drawn from Math.random: never 0, the fixed layout.
    const draws = [0, 0.25, 0.5, 0.75, 0.999999999];
    vi.spyOn(Math, 'random').mockImplementation(() => draws.shift()!);
    const seed = (r: number) => 1 + ((r * 0xfffffffe) >>> 0);
    physics.seeds = [];
    room = new Room({ ...RULES, obstacles: true });
    const a = join(room, 'A');
    expect(physics.seeds).toEqual([seed(0)]);
    expect(seed(0)).toBe(1);
    expect(lastMatch(a)).toMatchObject({ phase: 'wait', seed: 1 });
    // Round 1: a new draw, in the world and the match message.
    const b = join(room, 'B');
    expect(physics.seeds.at(-1)).toBe(seed(0.25));
    expect(lastMatch(a)).toMatchObject({ phase: 'ready', round: 1, seed: seed(0.25) });
    // A refit mid-countdown (2 obstacles for 6 players) keeps the round's place.
    const c = join(room, 'C');
    const d = join(room, 'D');
    const e = join(room, 'E');
    const f = join(room, 'F');
    expect(lastMatch(a)).toMatchObject({ phase: 'ready', count: 2, seed: seed(0.25) });
    expect(physics.seeds.slice(-2)).toEqual([seed(0.25), seed(0.25)]);
    // Round 2: another one.
    start();
    winRound(a, 0);
    nextRound();
    expect(lastMatch(c)).toMatchObject({ round: 2, seed: seed(0.5) });
    // Rebuilt while waiting: another one again.
    [b, c, d, e, f].forEach(x => room.disconnect(x));
    expect(lastMatch(a)).toMatchObject({ phase: 'wait', size: MAX_SIZE, seed: seed(0.75) });
    expect(physics.seeds.at(-1)).toBe(seed(0.75));
    expect(new Set(physics.seeds.map(String)).size).toBe(4);
    expect(seed(0.999999999)).toBeLessThan(2 ** 32);
  });

  it('brings every obstacle back, intact, at round start', () => {
    const a = join(room, 'A');
    join(room, 'B');
    start();
    physics.breaks = [0];
    room.tick();
    physics.breaks = [0, 1];
    room.tick();
    expect(snap(a).obs!.map(o => [o.hits, o.since >= 0])).toEqual([
      [2, true],
      [1, false],
      [0, false],
    ]);
    winRound(a, 0);
    // Frozen in the break: as they were.
    expect(snap(a).obs!.map(o => o.hits)).toEqual([2, 1, 0]);
    ticks(BREAK);
    expect(lastMatch(a)).toMatchObject({ phase: 'ready', round: 2 });
    expect(snap(a).obs).toEqual(
      Array(3).fill({ hits: 0, since: -1, angle: 0, times: 0, cast: -1, victim: 0, lag: 0 }),
    );
  });

  it('counts a hit only when the toucher changes or after a re-serve', () => {
    const a = join(room, 'A');
    const b = join(room, 'B');
    start();
    touch(0);
    touch(0);
    touch(1);
    touch(0);
    touch(0, 0); // same toucher: the goal, no hit
    touch(0); // re-served: a hit again
    goal(0);
    expect(line(a, 'A')).toMatchObject({ hits: 3, goals: 2 });
    expect(line(b, 'B')).toMatchObject({ hits: 1, goals: 0, points: 1 });
  });

  it('credits the goal to its last toucher, takes ownGoal on an own goal, nothing untouched', () => {
    const a = join(room, 'A');
    join(room, 'B');
    start();
    // Hit and goal in the same step: the hit counts first, then the goal.
    touch(0, 0);
    touch(0, 1); // own goal by A
    goal(1); // nobody touched it since the serve
    const m = lastMatch(a);
    expect(m).toMatchObject({ phase: 'break', round: 1, wins: [0, 1], winner: 1 });
    expect(line(a, 'A')).toMatchObject({ goals: 1, hits: 2, points: 1 + 20 + 1 - 10 });
    expect(line(a, 'B')).toMatchObject({ goals: 0, hits: 0, points: 10 });
  });

  it('wins a round at rules.goals, freezes for the break, then serves round 2', () => {
    const a = join(room, 'A');
    join(room, 'B');
    start();
    goal(0);
    expect(matches(a)).toHaveLength(3);
    goal(0);
    expect(lastMatch(a)).toMatchObject({ phase: 'break', round: 1, wins: [1, 0], winner: 0 });
    expect(texts(a).at(-2)).toEqual({ t: 'goal', team: 0, score: [2, 0] });

    const steps = physics.steps;
    const sent = binaries(a).length;
    room.receive(a, encodeInput(300, 300));
    ticks(5);
    expect(physics.steps).toBe(steps);
    expect(lastMatch(a).phase).toBe('break');
    // Snapshots keep going out, with the final score of the round and the world tick (2 steps
    // into the round) standing still, like the penguins.
    expect(binaries(a).length).toBeGreaterThan(sent);
    expect(decodeSnapshot(binaries(a).at(-1)!)!.score).toEqual([2, 0]);
    expect(
      new Set(
        binaries(a)
          .slice(sent)
          .map(b => decodeSnapshot(b)!.tick),
      ),
    ).toEqual(new Set([2]));
    room.tick();
    expect(lastMatch(a)).toMatchObject({ t: 'match', phase: 'ready', round: 2, wins: [1, 0] });
    expect(physics.steps).toBe(steps);
    expect(snap(a)).toMatchObject({
      score: [0, 0],
      paddles: [
        { x: 800, y: 200 },
        { x: 2400, y: 200 },
      ],
    });
  });

  it('plays the third round at 1-1, the decider', () => {
    const a = join(room, 'A');
    join(room, 'B');
    start();
    winRound(a, 0);
    nextRound();
    winRound(a, 1);
    nextRound();
    expect(lastMatch(a)).toMatchObject({ phase: 'play', round: 3, wins: [1, 1] });
    expect(winRound(a, 0)).toMatchObject({ phase: 'end', round: 3, wins: [2, 1], winner: 0 });
  });

  it('plays every round, even at 2-0: the most rounds won takes the match and its bonus', () => {
    const a = join(room, 'A');
    join(room, 'B');
    start();
    winRound(a, 1);
    nextRound();
    expect(winRound(a, 1)).toMatchObject({ phase: 'break', round: 2, wins: [0, 2], winner: 1 });
    nextRound();
    expect(lastMatch(a)).toMatchObject({ phase: 'play', round: 3 });
    // A takes the last round, B the match.
    expect(winRound(a, 0)).toMatchObject({ phase: 'end', round: 3, wins: [1, 2], winner: 1 });
    expect(line(a, 'B').points).toBe(10 + 10 + 30);
    expect(line(a, 'A').points).toBe(10);
  });

  it("gives a tied match, rounds being even, to the last round's winner", () => {
    room = new Room({ ...RULES, obstacles: true, rounds: 2 });
    const a = join(room, 'A');
    join(room, 'B');
    start();
    winRound(a, 1);
    nextRound();
    expect(winRound(a, 0)).toMatchObject({ phase: 'end', round: 2, wins: [1, 1], winner: 0 });
    expect(line(a, 'A').points).toBe(10 + 30);
    expect(line(a, 'B').points).toBe(10);
  });

  it.each([
    // joins, headStart, goals, expected round score: team 0 is the bigger one
    [5, 1, 10, [0, 1]],
    [3, 1, 10, [0, 1]],
    [3, 3, 10, [0, 3]],
    [3, 5, 2, [0, 1]], // capped one goal short of the round
  ])(
    'gives the smaller team a head start (%i players, headStart %i)',
    (n, headStart, goals, score) => {
      room = new Room({ ...RULES, obstacles: true, goals, headStart });
      const conns = Array.from({ length: n }, (_, i) => join(room, `P${i}`));
      // Round 1 started at 1v1.
      expect(snap(conns[0]).score).toEqual([0, 0]);
      start();
      winRound(conns[0], 0);
      nextRound();
      expect(snap(conns[0]).score).toEqual(score);
      // Head-start goals credit nobody.
      winRound(conns[0], 0);
      expect(lastMatch(conns[0]).ranking!.every(r => r.goals === 0)).toBe(true);
    },
  );

  it('gives two goals of head start to 1 player against 3', () => {
    room = new Room({ ...RULES, obstacles: true, goals: 10 });
    const conns = Array.from({ length: 5 }, (_, i) => join(room, `P${i}`));
    room.disconnect(conns[3]);
    start();
    winRound(conns[0], 0);
    // Set at round start, shown from the countdown on.
    ticks(BREAK);
    expect(snap(conns[0]).score).toEqual([0, 2]);
  });

  it.each([
    // joins, winner, match points
    [3, 1, 30 * 2], // 2v1, the single player wins
    [5, 1, 30 * 2], // 3v2: 1.5 rounds to 2
    [3, 0, 30], // the bigger team wins: no multiplier
  ] as const)(
    'multiplies the match bonus of an upset (%i players, team %i wins)',
    (n, t, bonus) => {
      room = new Room({ ...RULES, obstacles: true, rounds: 1, headStart: 0 });
      const conns = Array.from({ length: n }, (_, i) => join(room, `P${i}`));
      start();
      expect(winRound(conns[0], t)).toMatchObject({ phase: 'end', winner: t });
      const winners = lastMatch(conns[0]).ranking!.filter(r => r.team === t);
      expect(winners.map(r => r.points)).toEqual(winners.map(() => 10 + bonus));
    },
  );

  it('keeps the points of a leaver without bonus, and gives them back on rejoin by name', () => {
    const a = join(room, 'A');
    join(room, 'B');
    const c = join(room, ' C ');
    start();
    touch(me(c).id);
    room.disconnect(c);
    winRound(a, 0);
    expect(line(a, 'C')).toEqual({ ...me(c), points: 1, goals: 0, hits: 1, left: true });
    expect(line(a, 'A').points).toBe(10);

    // Back during the break, on the balanced team.
    const c2 = join(room, 'C');
    expect(lastMatch(c2)).toMatchObject({ phase: 'break', winner: 0 });
    expect(lastMatch(c2).ranking!.find(r => r.name === 'C')).toEqual({
      ...me(c2),
      points: 1,
      goals: 0,
      hits: 1,
    });
    nextRound();
    winRound(a, 0);
    nextRound();
    winRound(a, 0);
    expect(lastMatch(a).phase).toBe('end');
    expect(line(a, 'C')).toEqual({ ...me(c2), points: 1 + 10 + 10 + 30, goals: 0, hits: 1 });
    expect(lastMatch(a).ranking).toHaveLength(3);
  });

  it('gives the stats back on rejoin under the deduplicated name', () => {
    const a = join(room, 'A');
    join(room, 'B');
    const a2 = join(room, 'A');
    expect(me(a2).name).toBe('A 2');
    start();
    touch(me(a2).id);
    room.disconnect(a2);
    // The same raw name comes back while 'A' is still here: it lands on 'A 2' and its stats.
    const back = join(room, 'A');
    expect(me(back).name).toBe('A 2');
    winRound(a, 0);
    expect(line(a, 'A 2')).toMatchObject({ hits: 1 });
    expect(lastMatch(a).ranking).toHaveLength(3);
  });

  it('a newcomer mid-match plays at once and starts from 0, others keep their stats', () => {
    const a = join(room, 'A');
    join(room, 'B');
    start();
    touch(0);
    const c = join(room, 'C');
    expect(texts(c).map(m => m.t)).toEqual(['roster', 'match']);
    expect(lastMatch(c)).toMatchObject({ t: 'match', phase: 'play', round: 1, wins: [0, 0] });
    expect(me(c).team).toBe(0);
    winRound(a, 1); // A touched last: own goal
    expect(line(a, 'A')).toMatchObject({ points: 1 - 10, hits: 1 });
    expect(line(a, 'C')).toMatchObject({ points: 0, hits: 0 });
  });

  it.each([false, true])('drops the match when a team empties (during the break: %s)', brk => {
    const a = join(room, 'A');
    const b = join(room, 'B');
    start();
    touch(0);
    goal(0);
    if (brk) {
      goal(0);
    }
    room.disconnect(b);
    expect(lastMatch(a)).toMatchObject({ t: 'match', phase: 'wait', round: 0, wins: [0, 0] });
    // Free play again: physics runs, the score is left as is.
    const steps = physics.steps;
    expect(snap(a).score).toEqual(brk ? [2, 0] : [1, 0]);
    expect(physics.steps).toBe(steps + SNAP_EVERY);

    join(room, 'B');
    expect(lastMatch(a)).toMatchObject({ t: 'match', phase: 'ready', round: 1, wins: [0, 0] });
    start();
    winRound(a, 1);
    expect(line(a, 'A')).toMatchObject({ points: 0, hits: 0 });
  });

  it('starts a new match from scratch after endSec', () => {
    room = new Room({ ...RULES, obstacles: true, rounds: 1 });
    const a = join(room, 'A');
    join(room, 'B');
    start();
    touch(0);
    winRound(a, 0);
    expect(lastMatch(a).phase).toBe('end');
    const n = matches(a).length;
    const steps = physics.steps;
    ticks(11);
    expect(matches(a)).toHaveLength(n);
    expect(physics.steps).toBe(steps);
    room.tick();
    expect(lastMatch(a)).toMatchObject({
      t: 'match',
      phase: 'ready',
      round: 1,
      wins: [0, 0],
      left: left(0),
    });
    start();
    winRound(a, 1);
    expect(line(a, 'A')).toMatchObject({ points: 0, hits: 0, goals: 0 });
  });

  it('keeps the final ranking on screen when a team empties, then waits', () => {
    room = new Room({ ...RULES, obstacles: true, rounds: 1 });
    const a = join(room, 'A');
    const b = join(room, 'B');
    start();
    winRound(a, 0);
    room.disconnect(b);
    expect(lastMatch(a)).toMatchObject({ phase: 'end', winner: 0 });
    ticks(12);
    expect(lastMatch(a)).toMatchObject({ t: 'match', phase: 'wait', round: 0, wins: [0, 0] });
  });

  describe('scenes', () => {
    /** The scene of each match message c got since message n, phase by phase. */
    const told = (c: FakeConn, n = 0) =>
      matches(c)
        .slice(n)
        .map(m => `${m.phase} ${m.arena}`);

    it('take turns round after round, ice, sea then desert by default, the first one while waiting', () => {
      const a = join(room, 'A');
      expect(lastMatch(a)).toMatchObject({ phase: 'wait', arena: 'ice' });
      physics.arenas = [];
      join(room, 'B');
      start();
      winRound(a, 0);
      nextRound();
      winRound(a, 1);
      nextRound();
      expect(told(a)).toEqual([
        'wait ice',
        'ready ice',
        'play ice',
        'break ice',
        'ready sea',
        'play sea',
        'break sea',
        'ready desert',
        'play desert',
      ]);
      expect(lastMatch(a)).toMatchObject({ round: 3 });
      // A fresh world for each round, in its scene: a 3-round match plays each one once.
      expect(physics.arenas).toEqual(['ice', 'sea', 'desert']);
    });

    it('keep the round on its scene through a refit on a serve', () => {
      const a = join(room, 'A');
      join(room, 'B');
      start();
      winRound(a, 0);
      nextRound();
      // Round 2 at sea: four newcomers, fewer obstacles on the next serve, still at sea.
      ['C', 'D', 'E', 'F'].forEach(name => join(room, name));
      goal(0);
      expect(lastMatch(a)).toMatchObject({ phase: 'play', round: 2, arena: 'sea', count: 2 });
      expect(physics.arenas.slice(-2)).toEqual(['sea', 'sea']);
    });

    it('go back to the first one when a team empties, on the same rink', () => {
      const a = join(room, 'A');
      const b = join(room, 'B');
      start();
      winRound(a, 0);
      nextRound();
      touch(me(a).id);
      expect(lastMatch(a)).toMatchObject({ phase: 'play', round: 2, arena: 'sea' });
      const n = matches(a).length;
      room.disconnect(b);
      // Same size and count for 1 player as for 2: the scene alone calls for a fresh world.
      expect(told(a, n)).toEqual(['wait ice']);
      expect(lastMatch(a)).toMatchObject({ round: 0, size: MAX_SIZE, count: 3 });
      expect(physics.arenas.at(-1)).toBe('ice');
      // Back to a match: round 1 on ice.
      join(room, 'B');
      expect(told(a, n)).toEqual(['wait ice', 'ready ice']);
    });

    it.each([
      ['sea', ['sea', 'sea', 'sea']],
      [['sea'], ['sea', 'sea', 'sea']],
      [
        ['classic', 'ice'],
        ['classic', 'ice', 'classic'],
      ],
      [
        ['sea', 'classic', 'ice'],
        ['sea', 'classic', 'ice'],
      ],
      ['desert', ['desert', 'desert', 'desert']],
      [
        ['desert', 'ice'],
        ['desert', 'ice', 'desert'],
      ],
    ] as [Arena | Arena[], Arena[]][])('%j plays %j', (arena, scenes) => {
      room = new Room({ ...RULES, obstacles: true, arena });
      const a = join(room, 'A');
      expect(lastMatch(a)).toMatchObject({ phase: 'wait', arena: scenes[0] });
      join(room, 'B');
      const played: Arena[] = [];
      for (let round = 1; round <= 3; round++) {
        start();
        played.push(lastMatch(a).arena);
        expect(lastMatch(a)).toMatchObject({ phase: 'play', round });
        winRound(a, (round % 2) as Team);
        ticks(BREAK);
      }
      expect(played).toEqual(scenes);
    });
  });

  describe('rink', () => {
    const rink = (c: FakeConn) => {
      const { size, count } = lastMatch(c);
      return [size, count];
    };

    it('follows the players while the puck waits at its serve spot, never once it is in play', async () => {
      const { clampPaddle } = await import('./physics');
      const a = join(room, 'A');
      join(room, 'B');
      expect(rink(a)).toEqual([MAX_SIZE, 3]);

      // Four newcomers during the countdown: fewer obstacles at once, told to everyone, paddles
      // respawned on the rink, the same size.
      const c = join(room, 'C');
      ['D', 'C2', 'D2'].forEach(name => join(room, name));
      expect(lastMatch(a)).toMatchObject({ phase: 'ready', round: 1, size: MAX_SIZE, count: 2 });
      expect(rink(c)).toEqual([MAX_SIZE, 2]);
      // As many obstacle states as obstacles on the new rink, all of them intact.
      expect(snap(a).obs).toEqual(
        Array(2).fill({ hits: 0, since: -1, angle: 0, times: 0, cast: -1, victim: 0, lag: 0 }),
      );
      expect(snap(a).paddles.map(p => [p.x, p.y])).toEqual(
        [100, 100, 200, 200, 300, 300]
          .map((y, i) => [i % 2 ? 1200 : 400, y])
          .map(([x, y]) => [x * MAX_SIZE, y * MAX_SIZE].map(v => Math.round(v * 16) / 16)),
      );
      room.receive(c, encodeInput(1500, 300));
      expect(clampPaddle).toHaveBeenLastCalledWith(0, 1500, 300, MAX_SIZE, PADDLE_R);

      // In play: a newcomer gets the current rink, nobody else is bothered.
      start();
      expect(lastMatch(a).phase).toBe('play');
      touch(me(a).id);
      const n = matches(a).length;
      const made = physics.rinks.length;
      const e = join(room, 'E');
      join(room, 'F');
      expect(matches(a)).toHaveLength(n);
      expect(physics.rinks).toHaveLength(made);
      expect(rink(e)).toEqual([MAX_SIZE, 2]);

      // The next serve (after a goal) fits the 8 players, no obstacles left, the score kept.
      goal(0);
      expect(lastMatch(a)).toMatchObject({ phase: 'play', size: MAX_SIZE, count: 0 });
      expect(snap(a).score).toEqual([1, 0]);
    });

    it('follows arrivals and departures live while waiting, the score kept', () => {
      const conns = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'].map(name =>
        join(room, name),
      );
      const [a] = conns;
      start();
      winRound(a, 0);
      nextRound();
      expect(rink(a)).toEqual([MAX_SIZE, 0]);
      goal(0);
      touch(me(a).id);
      // Team 1 empties with the puck in play: waiting with 6 players, told once.
      const n = matches(a).length;
      [1, 3, 5, 7, 9, 11].forEach(i => room.disconnect(conns[i]));
      expect(matches(a).slice(n)).toEqual([
        expect.objectContaining({ phase: 'wait', size: MAX_SIZE, count: 2 }),
      ]);
      const s = snap(a);
      expect(s.score).toEqual([1, 0]);
      expect(s.paddles.map(p => p.x)).toEqual(Array(6).fill(Math.round(400 * MAX_SIZE * 16) / 16));

      // Four more leave: back to 3 obstacles, told to the others; one joins on team 1: a new match.
      [2, 4, 6, 8].forEach(i => room.disconnect(conns[i]));
      expect(lastMatch(a)).toMatchObject({ phase: 'wait', size: MAX_SIZE, count: 3 });
      expect(snap(a).obs).toHaveLength(3);
      // Respawned on the rink of 3 obstacles as the sixth left (spots 0 to 4), kept since.
      expect(snap(a)).toMatchObject({
        score: [1, 0],
        paddles: [
          { x: 800, y: 200 },
          { x: 800, y: 1000 },
        ],
      });
      const g = join(room, 'G');
      expect(lastMatch(g)).toMatchObject({
        phase: 'ready',
        round: 1,
        size: MAX_SIZE,
        count: 3,
      });
      expect(texts(g).map(m => m.t)).toEqual(['roster', 'match']);
    });

    it('tells a newcomer while waiting once, rink changed or not', () => {
      const a = join(room, 'A');
      expect(texts(a).map(m => m.t)).toEqual(['roster', 'match']);
      expect(rink(a)).toEqual([MAX_SIZE, 3]);
      expect(physics.rinks).toEqual([[MAX_SIZE, 3]]);
      room.disconnect(a);
      expect(physics.rinks).toEqual([
        [MAX_SIZE, 3],
        [MAX_SIZE, 3],
      ]);
    });
  });

  it('ranks by points, then goals, then hits, then who got there first', () => {
    room = new Room({ ...RULES, obstacles: true, hit: 1, goal: 2, ownGoal: 0, roundWin: 0 });
    const conns = ['A', 'B', 'C', 'D'].map(name => join(room, name));
    const [a, b, c, d] = conns.map(c => me(c).id);
    start();
    touch(b);
    touch(a, 0); // A: 1 hit + 1 goal = 3
    touch(d, 1); // D: 3 as well, later
    [c, b, c, b, c].forEach(id => touch(id)); // B reaches 3 hits before C
    goal(1); // own goal by C, free here: the round ends
    expect(lastMatch(conns[0]).ranking!.map(r => [r.name, r.points, r.goals, r.hits])).toEqual([
      ['A', 3, 1, 1],
      ['D', 3, 1, 1],
      ['B', 3, 0, 3],
      ['C', 3, 0, 3],
    ]);
  });

  it('ranks more hits first on equal points and goals', () => {
    room = new Room({ ...RULES, obstacles: true, hit: 0, roundWin: 0 });
    const conns = ['A', 'B', 'C'].map(name => join(room, name));
    start();
    touch(0, 0); // A: 1 goal, 1 hit
    touch(1);
    touch(2);
    touch(1, 1); // B: 1 goal, 2 hits, later
    goal(0); // untouched since the serve: ends the round, nobody credited
    expect(lastMatch(conns[0]).ranking!.map(r => r.name)).toEqual(['B', 'A', 'C']);
  });
});

describe('Room tables', () => {
  const READY = 12;
  const BREAK = 6;
  const RULES = {
    goals: 2,
    readySec: READY / TICK_HZ,
    breakSec: BREAK / TICK_HZ,
    endSec: 12 / TICK_HZ,
  };
  let room: Room;

  beforeEach(() => {
    Object.assign(physics, {
      goal: -1,
      hit: -1,
      breaks: [],
      at: undefined,
      tick0: 0,
      rinks: [],
      seeds: [],
    });
    vi.restoreAllMocks();
    room = new Room({ ...RULES, obstacles: true });
  });

  afterEach(() => {
    physics.at = undefined;
  });

  const ticks = (n: number) => {
    for (let i = 0; i < n; i++) {
      room.tick();
    }
  };
  const matches = (c: FakeConn) =>
    texts(c).filter(m => m.t === 'match') as Extract<ServerText, { t: 'match' }>[];
  const lastMatch = (c: FakeConn) => matches(c).at(-1)!;
  const players = (n: number) => Array.from({ length: n }, (_, i) => join(room, `P${i}`));
  /** The tables as the roster tells them: per table, the teams of its players. */
  const tables = (c: FakeConn) => {
    const out: Team[][] = [];
    lastRoster(c).players.forEach(p => (out[p.table ?? 0] ??= []).push(p.team));
    return out;
  };
  /** Team `team` scores at the table of paddle `id`, touched by it first. */
  const score = (id: number, team: Team) => {
    physics.at = id;
    Object.assign(physics, { hit: id });
    room.tick();
    Object.assign(physics, { goal: team });
    room.tick();
    physics.at = undefined;
  };
  /** The id of a player of team `team` at table `i`. */
  const seat = (c: FakeConn, i: number, team: Team) =>
    lastRoster(c).players.find(p => (p.table ?? 0) === i && p.team === team)!.id;

  it('keeps one table up to rules.table players, nothing more on the wire', () => {
    const conns = players(4);
    ticks(READY);
    expect(lastMatch(conns[0])).toMatchObject({ phase: 'play', size: MAX_SIZE, count: 3 });
    expect(lastMatch(conns[0]).table).toBeUndefined();
    expect(lastMatch(conns[0]).boards).toBeUndefined();
    expect(lastRoster(conns[0]).players.every(p => p.table === undefined)).toBe(true);
  });

  it.each([
    [5, [3, 2]],
    [6, [3, 3]],
    [7, [4, 3]],
    [8, [4, 4]],
    [9, [3, 3, 3]],
    [12, [4, 4, 4]],
    [16, [4, 4, 4, 4]],
  ])('deals %i players to tables of %j, both teams at each', (n, sizes) => {
    // Dealt again on every arrival during the countdown.
    const again = players(n);
    const t = tables(again[0]);
    expect(t.map(x => x.length)).toEqual(sizes);
    t.forEach(x => expect(new Set(x).size).toBe(2));
    // Each table on the rink of its own players, its index and every board in its match message.
    again.forEach(c => {
      const m = lastMatch(c);
      const i = me(c).table!;
      expect(m).toMatchObject({
        phase: 'ready',
        table: i,
        size: MAX_SIZE,
      });
      expect(m.boards).toHaveLength(sizes.length);
    });
  });

  it('sends each table its own snapshots and goals, the boards to the others', () => {
    const conns = players(8);
    ticks(READY);
    const at = (i: number) => conns.filter(c => me(c).table === i);
    const [a, b] = [at(0), at(1)];
    expect(a).toHaveLength(4);
    ticks(SNAP_EVERY);
    const ids = (c: FakeConn) =>
      decodeSnapshot(binaries(c).at(-1)!)!
        .paddles.map(p => p.id)
        .sort();
    expect(ids(a[0])).toEqual(
      lastRoster(a[0])
        .players.filter(p => p.table === 0)
        .map(p => p.id)
        .sort(),
    );
    expect(ids(b[0])).not.toEqual(ids(a[0]));

    // The goal names its last toucher: the scorer here.
    const by = seat(a[0], 0, 0);
    score(by, 0);
    expect(texts(a[0]).at(-1)).toEqual({ t: 'goal', team: 0, score: [1, 0], by });
    expect(texts(b[0]).at(-1)).toEqual({
      t: 'boards',
      boards: [{ score: [1, 0] }, { score: [0, 0] }],
    });
    // The touch and the goal went to the paddle of table 0 only.
    expect(texts(b[0]).some(m => m.t === 'goal')).toBe(false);
  });

  it('ends the round when every table is won, by the team that won the most tables', () => {
    const conns = players(12);
    ticks(READY);
    const c = conns[0];
    const at = (i: number) => conns.find(x => me(x).table === i)!;
    // Table 0 won by Left: its players wait on 'break' with no round winner, the others play on.
    score(seat(c, 0, 0), 0);
    score(seat(c, 0, 0), 0);
    expect(lastMatch(at(0))).toMatchObject({ phase: 'break', won: 0 });
    expect(lastMatch(at(0)).winner).toBeUndefined();
    expect(lastMatch(at(1)).phase).toBe('play');
    expect(texts(at(1)).at(-1)).toMatchObject({ t: 'boards', boards: [{ winner: 0 }, {}, {}] });
    // Its winners got the round's points: 10 each, the scorer 2 hits (each after a serve) and 2 goals on top.
    const points = Object.fromEntries(lastMatch(at(0)).ranking!.map(r => [r.id, r.points]));
    const scorer = seat(c, 0, 0);
    lastRoster(c).players.forEach(p =>
      expect(points[p.id]).toBe(
        p.id === scorer ? 10 + 2 + 40 : p.table === 0 && p.team === 0 ? 10 : 0,
      ),
    );

    score(seat(c, 1, 1), 1);
    score(seat(c, 1, 1), 1);
    expect(lastMatch(at(1))).toMatchObject({ phase: 'break', won: 1 });
    score(seat(c, 2, 0), 0);
    score(seat(c, 2, 0), 0);
    // Two tables to one: Left wins round 1, everyone told at once, each with its table's result.
    conns.forEach(x =>
      expect(lastMatch(x)).toMatchObject({ phase: 'break', round: 1, winner: 0, wins: [1, 0] }),
    );
    expect(lastMatch(at(1)).won).toBe(1);

    // Round 2 deals the tables again, on the next scene.
    ticks(BREAK);
    expect(lastMatch(c)).toMatchObject({ phase: 'ready', round: 2, arena: 'sea' });
    expect(tables(c).map(x => x.length)).toEqual([4, 4, 4]);
  });

  it('breaks a tie in tables won by the goals at every table, then by the first table won', () => {
    room = new Room({ ...RULES, obstacles: true, goals: 3 });
    const conns = players(8);
    ticks(READY);
    const c = conns[0];
    // Right wins table 1 3-2, Left wins table 0 3-0: Left scored more.
    score(seat(c, 1, 0), 0);
    score(seat(c, 1, 0), 0);
    [0, 1, 2].forEach(() => score(seat(c, 1, 1), 1));
    [0, 1, 2].forEach(() => score(seat(c, 0, 0), 0));
    expect(lastMatch(c)).toMatchObject({ phase: 'break', winner: 0 });

    // Round 2: 3-0 and 0-3, even goals: the first table won decides.
    ticks(BREAK + READY);
    [0, 1, 2].forEach(() => score(seat(c, 1, 1), 1));
    [0, 1, 2].forEach(() => score(seat(c, 0, 0), 0));
    expect(lastMatch(c)).toMatchObject({ phase: 'break', winner: 1, wins: [1, 1] });
  });

  it('gives a table to the side left alone when the other side empties mid-round', () => {
    const conns = players(8);
    ticks(READY);
    const c = conns[0];
    const right = conns.filter(x => me(x).table === 1 && me(x).team === 1);
    const left = conns.find(x => me(x).table === 1 && me(x).team === 0)!;
    right.forEach(x => room.disconnect(x));
    expect(lastMatch(left)).toMatchObject({ phase: 'break', won: 0 });
    // Table 0 still plays: the round ends when it is won.
    expect(lastMatch(conns.find(x => me(x).table === 0)!).phase).toBe('play');
    score(seat(c, 0, 1), 1);
    score(seat(c, 0, 1), 1);
    // One table each, Right scored 2 to 0.
    expect(lastMatch(left)).toMatchObject({ phase: 'break', winner: 1 });
  });

  it('seats a newcomer mid-round at the smallest table, then deals everyone again', () => {
    const conns = players(6);
    ticks(READY);
    const n = join(room, 'N');
    const i = me(n).table!;
    expect(lastRoster(conns[0]).players.filter(p => p.table === i)).toHaveLength(4);
    expect(lastMatch(n)).toMatchObject({ phase: 'play', table: i, boards: [{}, {}] });
    ticks(SNAP_EVERY);
    expect(decodeSnapshot(binaries(n).at(-1)!)!.paddles).toHaveLength(4);
  });

  it('plays 3 rounds on the 3 scenes and ranks everyone of every table together', () => {
    room = new Room({ ...RULES, obstacles: true, goals: 1 });
    const conns = players(8);
    const c = conns[0];
    const arenas: string[] = [];
    for (let r = 0; r < 3; r++) {
      ticks(READY);
      arenas.push(lastMatch(c).arena);
      score(seat(c, 0, 0), 0);
      score(seat(c, 1, 0), 0);
      if (r < 2) {
        ticks(BREAK);
      }
    }
    expect(arenas).toEqual(['ice', 'sea', 'desert']);
    const end = lastMatch(c);
    expect(end).toMatchObject({ phase: 'end', winner: 0, wins: [3, 0] });
    expect(end.ranking).toHaveLength(8);
    // Left: 3 table wins (10 each) and the match (30); 2 scorers got 20 per goal on top.
    expect(end.ranking!.filter(r => r.team === 0).every(r => r.points >= 60)).toBe(true);
    expect(end.ranking!.filter(r => r.team === 1).every(r => r.points === 0)).toBe(true);
  });

  it('answers full past rules.players', () => {
    room = new Room({ ...RULES, obstacles: true, players: 12 });
    players(12);
    const late = join(room, 'late');
    expect(texts(late)).toEqual([{ t: 'full' }]);
    expect(room.size).toBe(12);
  });

  it('seats everyone back at one table when a team empties', () => {
    const conns = players(8);
    ticks(READY);
    conns.filter(x => me(x).team === 1).forEach(x => room.disconnect(x));
    const c = conns[0];
    expect(lastMatch(c)).toMatchObject({ phase: 'wait', size: MAX_SIZE });
    expect(lastMatch(c).table).toBeUndefined();
    ticks(SNAP_EVERY);
    expect(decodeSnapshot(binaries(c).at(-1)!)!.paddles).toHaveLength(4);
    expect(lastRoster(c).players.every(p => p.table === undefined)).toBe(true);
  });
});
