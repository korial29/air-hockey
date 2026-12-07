import { describe, expect, it, vi } from 'vitest';
import { THINK, mind, move, think } from './bots';
import type { Mind } from './bots';
import { CREASE, H, TICK_HZ, W } from './constants';
import { createWorld, step } from './physics';
import type { ServerText } from './protocol';
import { Room } from './room';
import type { Conn, Paddle, Team, World } from './types';

// The real room and physics: bots play whole matches here.
const peer = () => {
  const said: ServerText[] = [];
  const conn: Conn = { send: d => typeof d === 'string' && said.push(JSON.parse(d)) };
  return { conn, said };
};

const enter = (room: Room, name: string) => {
  const p = peer();
  room.connect(p.conn);
  room.receive(p.conn, JSON.stringify({ t: 'join', name }));
  return p;
};

const roster = (said: ServerText[]) => {
  const r = said.filter(m => m.t === 'roster').at(-1);
  if (r?.t !== 'roster') {
    throw new Error('no roster');
  }
  return r.players;
};

describe('bots', () => {
  it('join with the first player, balanced across the teams, and leave with the last one', () => {
    const room = new Room({ bots: 3 });
    expect(room.size).toBe(0);
    const ana = enter(room, 'Ana');
    const players = roster(ana.said);
    expect(players.map(p => [p.name, p.team])).toEqual([
      ['Ana', 0],
      ['Bot 1', 1],
      ['Bot 2', 0],
      ['Bot 3', 1],
    ]);
    // A second player does not bring more.
    const bob = enter(room, 'Bob');
    expect(room.size).toBe(5);
    room.disconnect(ana.conn);
    expect(room.size).toBe(4);
    room.disconnect(bob.conn);
    expect(room.size).toBe(0);
    // The next first player brings them again.
    enter(room, 'Cleo');
    expect(room.size).toBe(4);
  });

  it('take only the seats left', () => {
    const room = new Room({ bots: 20, players: 6 });
    enter(room, 'Ana');
    expect(room.size).toBe(6);
    expect(roster(enter(room, 'Bob').said).filter(p => p.name.startsWith('Bot'))).toHaveLength(4);
  });

  it('give their seats to players who come into a full room, keeping the teams even', () => {
    // 1 player and 15 bots: the room is full, of bots.
    const room = new Room({ bots: 15 });
    const ana = enter(room, 'Ana');
    expect(room.size).toBe(16);
    // Three more players: each one takes a bot's seat, none is turned away.
    const late = ['Bob', 'Cleo', 'Dan'].map(name => enter(room, name));
    for (const p of late) {
      expect(p.said).not.toContainEqual({ t: 'full' });
    }
    expect(room.size).toBe(16);
    const players = roster(ana.said);
    expect(players.filter(p => !p.name.startsWith('Bot'))).toHaveLength(4);
    expect(players.filter(p => p.name.startsWith('Bot'))).toHaveLength(12);
    const sides = [0, 1].map(t => players.filter(p => p.team === t).length);
    expect(sides).toEqual([8, 8]);
    // A full room of players still turns the next one away.
    const full = new Room({ players: 2 });
    enter(full, 'Ana');
    enter(full, 'Bob');
    expect(enter(full, 'Cleo').said).toEqual([{ t: 'full' }]);
    // The bots that left are not summoned again: the players keep their seats.
    room.disconnect(late[0].conn);
    expect(room.size).toBe(15);
  });

  it('play a whole match against a player who does not move, up to the podium', () => {
    // The bots aim a little off at random: a seeded draw, the same match every run.
    let seed = 7;
    const random = vi
      .spyOn(Math, 'random')
      .mockImplementation(() => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646);
    // One goal a round: three rounds are a few simulated minutes, a long sweep on a loaded runner.
    const room = new Room({ bots: 3, goals: 1, readySec: 0, breakSec: 0.1, endSec: 1 });
    const ana = enter(room, 'Ana');
    let end: Extract<ServerText, { t: 'match' }> | undefined;
    for (let t = 0; t < TICK_HZ * 900 && !end; t++) {
      room.tick();
      const m = ana.said.at(-1);
      end = m?.t === 'match' && m.phase === 'end' ? m : undefined;
    }
    expect(end?.ranking?.map(r => r.name).sort()).toEqual(['Ana', 'Bot 1', 'Bot 2', 'Bot 3']);
    // The bots scored: some goals on the podium.
    expect(end!.ranking!.reduce((n, r) => n + r.goals, 0)).toBeGreaterThan(0);
    random.mockRestore();
  }, 30_000);
});

// The bots alone, on the real physics: an empty rink (classic, no obstacles) of the size every
// table has, 2.
const SIZE = 2;
const X = W * SIZE;
const Y = H * SIZE;

/** The same draws at every run. */
const seeded = (seed = 7) =>
  vi
    .spyOn(Math, 'random')
    .mockImplementation(() => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646);

interface Bot {
  m: Mind;
  p: Paddle;
  role: number;
}

const rink = (): World => createWorld('classic', SIZE, 0);

const seat = (w: World, team: Team, x: number, y: number, role = 0): Bot => {
  const p: Paddle = { id: w.paddles.length, team, x, y, vx: 0, vy: 0, tx: x, ty: y };
  w.paddles.push(p);
  return { m: mind(), p, role };
};

/** Plays up to `secs`, as the room does: a thought every THINK ticks, a move at each. */
const play = (w: World, bots: Bot[], secs: number, each: (goal: Team | -1) => boolean | void) => {
  for (let t = 0; t < secs * TICK_HZ; t++) {
    for (const { m, p, role } of bots) {
      if (t % THINK == 0) {
        think(m, p, w, role);
      }
      move(m, p, w);
    }
    if (each(step(w, 1 / TICK_HZ))) {
      return;
    }
  }
};

describe('a bot', () => {
  it("glides: its mallet never jumps, at a hand's speed and acceleration", () => {
    const random = seeded();
    const w = rink();
    const bots = [seat(w, 0, 200, Y / 2), seat(w, 1, X - 200, Y / 2)];
    // The hand's top speed and acceleration on this rink (SPEED and ACCEL in bots.ts, times 2),
    // per tick. The mallets used to cross 60 units in a tick, toward a new spot six times a second.
    const top = (1300 * SIZE) / TICK_HZ;
    const push = (16000 * SIZE) / TICK_HZ;
    let hits = 0;
    play(w, bots, 60, () => {
      hits += +(w.hit >= 0);
      for (const { m, p } of bots) {
        const was = { x: p.x - p.vx / TICK_HZ, y: p.y - p.vy / TICK_HZ };
        expect(Math.hypot(p.x - was.x, p.y - was.y)).toBeLessThanOrEqual(top + 1e-6);
        expect(Math.hypot(m.vx, m.vy)).toBeLessThanOrEqual(top * TICK_HZ + 1e-6);
        const { vx, vy } = m;
        // The next move changes the hand's velocity by `push` at most.
        const next = { ...m };
        move(next, { ...p }, w);
        expect(Math.hypot(next.vx - vx, next.vy - vy)).toBeLessThanOrEqual(push + 1e-6);
      }
    });
    // And they did play.
    expect(hits).toBeGreaterThan(10);
    random.mockRestore();
  });

  it('gets behind a puck at rest in its half and shoots it into the open goal', () => {
    const random = seeded();
    for (const team of [0, 1] as const) {
      const w = rink();
      // Ahead of the puck, on the wrong side of it: it has to go round.
      const bot = seat(w, team, team ? X - 2000 : 2000, Y / 2 + 40);
      Object.assign(w.puck, { x: team ? X - 1500 : 1500, y: Y / 2 + 300 });
      let scored: Team | -1 = -1;
      play(w, [bot], 10, goal => (scored = goal) != -1);
      expect(scored).toBe(team);
    }
    random.mockRestore();
  });

  it('stops a shot at its goal when it reads it well', () => {
    // No error in its reading of the puck (rnd() is 0).
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const w = rink();
    const bot = seat(w, 0, 1040, Y / 2);
    // From the far half, at the low corner of the mouth.
    Object.assign(w.puck, { x: X - 1500, y: Y / 2 - 700, vx: -2000, vy: 560 });
    w.live = true;
    let scored: Team | -1 = -1;
    let hit = false;
    play(w, [bot], 2, goal => {
      hit ||= w.hit == bot.p.id;
      return (scored = goal) != -1;
    });
    expect(scored).toBe(-1);
    expect(hit).toBe(true);
    random.mockRestore();
  });

  it('keeps its goal, a mallet or two from the mouth, while a teammate plays the puck', () => {
    const random = seeded();
    const w = rink();
    const keeper = seat(w, 0, 1500, 300, 1);
    const bots = [seat(w, 0, 900, Y / 2), keeper, seat(w, 1, X - 900, Y / 2)];
    let out = 0;
    let t = 0;
    play(w, bots, 30, () => {
      // Two seconds to get home, then it stays.
      if (t++ > 2 * TICK_HZ) {
        // Its arc is inside the crease; a shot may draw it to a post, just outside.
        out += +(Math.hypot(keeper.p.x, keeper.p.y - Y / 2) > CREASE * SIZE + 100);
      }
    });
    expect(out).toBe(0);
    random.mockRestore();
  });
});

describe('bots with a player', () => {
  it('play the puck themselves when the player of their team stands still', () => {
    const random = seeded();
    // Ana and Bot 2 against Bot 1. Ana never moves: Bot 2 does not wait for her.
    const room = new Room({ bots: 2, arena: 'classic', goals: 3, rounds: 1, readySec: 0 });
    const ana = enter(room, 'Ana');
    let end: Extract<ServerText, { t: 'match' }> | undefined;
    for (let t = 0; t < TICK_HZ * 600 && !end; t++) {
      room.tick();
      const m = ana.said.at(-1);
      end = m?.t === 'match' && m.phase === 'end' ? m : undefined;
    }
    expect(end?.ranking?.find(r => r.name === 'Bot 2')?.hits).toBeGreaterThan(5);
    random.mockRestore();
  });
});
