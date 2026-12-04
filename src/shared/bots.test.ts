import { describe, expect, it, vi } from 'vitest';
import { TICK_HZ } from './constants';
import type { ServerText } from './protocol';
import { Room } from './room';
import type { Conn } from './types';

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
    const room = new Room({ bots: 3, goals: 2, readySec: 0, breakSec: 0.1, endSec: 1 });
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
  });
});
