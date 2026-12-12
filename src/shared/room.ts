import { layout, scene } from './arena';
import { THINK, mind, move, think } from './bots';
import type { Mind } from './bots';
import { MAX_NAME, RULES, SNAP_EVERY, TICK_HZ, paddleR } from './constants';
import { clampPaddle, createWorld, skate, spawnPoint, standing, step } from './physics';
import { decodeInput, encodeSnapshot, parseText } from './protocol';
import type { ClientText, ServerText } from './protocol';
import type {
  Arena,
  Board,
  Conn,
  Every,
  Paddle,
  Phase,
  PlayerInfo,
  Rank,
  Rules,
  Team,
  World,
} from './types';

type Match = Extract<ServerText, { t: 'match' }>;

/** One game of the match: its own rink, puck and players, at most rules.table of them. */
interface Table {
  world: World;
  /** Last toucher of the puck; none after a serve or a goal. */
  last?: Player;
  /** The round is over here: the team that won it, -1 when a side emptied with nobody to win. */
  done?: Team | -1;
}

interface Player {
  conn: Conn;
  info: PlayerInfo;
  paddle: Paddle;
  /** The table it plays at. */
  t: Table;
  /** Stats of the current match; absent until the player is part of one. */
  rank?: Rank;
}

/** A bot's peer: the host steers it (see steer), it is told nothing. */
const robot = (): Conn => ({ send() {} });

/** Ticks run at most this many times per timer callback, so a stalled host does not spiral. */
const MAX_CATCH_UP = 20;

/** First n characters (code points) of s, trimmed. */
const cut = (s: string, n: number): string => Array.from(s).slice(0, n).join('').trim();

const cleanName = (raw: unknown): string =>
  cut(
    (typeof raw === 'string' ? raw : '')
      .replace(/\s+/g, ' ')
      .replace(/\p{Cc}/gu, '')
      .trim(),
    MAX_NAME,
  );

/** name, or name 2, name 3… (base cut to stay within MAX_NAME) when it is taken. */
const unique = (name: string, taken: string[]): string => {
  let out = name;
  for (let n = 2; taken.includes(out); n++) {
    out = `${cut(name, MAX_NAME - 1 - `${n}`.length)} ${n}`;
  }
  return out;
};

const fresh = (info: PlayerInfo): Rank => ({ ...info, points: 0, goals: 0, hits: 0 });
/** A new seed for the icebergs (vortices, whirlwinds), never 0 (the fixed layout). */
const seed = (): number => 1 + ((Math.random() * 0xfffffffe) >>> 0);
const idle = ({ goals, rounds }: Rules): Match => ({
  t: 'match',
  phase: 'wait',
  round: 0,
  wins: [0, 0],
  arena: 'ice',
  size: 1,
  count: 0,
  seed: 0,
  goals,
  rounds,
});

/** Players per team of a list of paddles. */
const sides = (paddles: Paddle[]): number[] => {
  const n = [0, 0];
  paddles.forEach(p => n[p.team]++);
  return n;
};

/** a, shuffled in place. */
const shuffle = <T>(a: T[]): T[] => {
  for (let i = a.length; i > 1;) {
    const j = Math.floor(Math.random() * i--);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const setEvery: Every = (cb, ms) => {
  const id = setInterval(cb, ms);
  return () => clearInterval(id);
};

/**
 * One match, transport-agnostic. The Node server and the local host tab both
 * drive a Room: they feed it connections and frames, the room answers through Conn.send.
 *
 * A tournament past rules.table players: each round the players are dealt to tables of at most
 * that many, played in parallel, each on its own rink, both teams at every table. A round ends
 * once every table has a winner; the team that won the most tables wins it (see end).
 */
export class Room {
  /** Every connected peer; null until it joins. */
  private peers = new Map<Conn, Player | null>();
  /** The tables of the round; one while waiting. Never empty. */
  private tables: Table[];
  /** Winners of the round's tables, in the order they finished. */
  private order: Team[] = [];
  /** Room ticks, frozen phases included: the snapshot cadence. */
  private ticks = 0;
  private halt: (() => void) | undefined;
  private rules: Rules;
  /** The match state, as broadcast. */
  private m: Match;
  /** Ticks left in 'ready', 'break' or 'end'. */
  private timer = 0;
  /**
   * Everyone who played the current match, left ones included, in the order their points last
   * changed: the stable sort of the ranking then puts whoever reached a total first ahead.
   */
  private stats: Rank[] = [];

  /** The bots' peers, while they play (see summon), and what each has in mind (see bots.ts). */
  private bots = new Map<Conn, Mind>();

  /** Missing rules fall back to RULES. */
  public constructor(rules: Partial<Rules> = {}) {
    this.rules = { ...RULES, ...rules };
    // The rink of layout(0); fit() and next() move the world onto the one the players call for.
    this.tables = [this.empty()];
    this.m = idle(this.rules);
  }

  /** Number of joined players. */
  public get size(): number {
    return this.players().length;
  }

  /** A peer opened. Nothing is sent until it joins. */
  public connect(conn: Conn): void {
    this.peers.set(conn, null);
  }

  /** A text (JSON) or binary frame from a peer. */
  public receive(conn: Conn, data: string | ArrayBuffer): void {
    const p = this.peers.get(conn);
    if (typeof data === 'string') {
      const msg = parseText<ClientText>(data);
      if (p === null && msg?.t === 'join') {
        this.join(conn, msg.name);
        // The first player brings the bots.
        if (!this.bots.size) {
          this.summon();
        }
      } else if (p && msg?.t === 'ping' && typeof msg.n === 'number') {
        conn.send(JSON.stringify({ t: 'pong', n: msg.n } satisfies ServerText));
      }
      return;
    }
    const input = p && decodeInput(data);
    if (input) {
      [p.paddle.tx, p.paddle.ty] = clampPaddle(
        p.info.team,
        input.x,
        input.y,
        p.t.world.size,
        paddleR(p.t.world.count),
      );
    }
  }

  /** A peer left: its paddle goes, the roster goes out again. */
  public disconnect(conn: Conn): void {
    const p = this.peers.get(conn);
    this.peers.delete(conn);
    if (!p) {
      return;
    }
    const { t } = p;
    const w = t.world;
    w.paddles = w.paddles.filter(q => q !== p.paddle);
    if (t.last === p) {
      t.last = undefined;
    }
    if (p.rank) {
      p.rank.left = true;
    }
    if (this.bots.size && this.size == this.bots.size) {
      // The last player left: the bots go with it, and the room is empty again.
      const bots = [...this.bots.keys()];
      this.bots.clear();
      bots.forEach(b => this.disconnect(b));
      return;
    }
    if (this.size) {
      this.roster();
    } else {
      // Last one out: the next game starts from 0-0.
      this.tables = [this.empty()];
      this.ticks = 0;
    }
    if (this.sync() || this.relay()) {
      return;
    }
    const n = sides(w.paddles);
    if (this.m.phase === 'play' && t.done === undefined && !(n[0] && n[1])) {
      // A side of this table emptied mid-round: the other one wins it.
      this.finish(t, n[0] ? 0 : n[1] ? 1 : -1);
    } else if (this.fit(t)) {
      this.tell(t);
    }
  }

  /** One physics step of 1 / TICK_HZ; a snapshot goes out every SNAP_EVERY ticks. */
  public tick(): void {
    if (!this.size) {
      return;
    }
    if (this.bots.size) {
      this.steer();
    }
    const { phase } = this.m;
    if (phase === 'ready') {
      // Countdown: the paddles get into position, the puck, the obstacles and w.tick wait.
      this.tables.forEach(t => skate(t.world, 1 / TICK_HZ));
      if (--this.timer < 1) {
        this.go('play');
      }
    } else if (phase === 'break' || phase === 'end') {
      // Frozen: no physics, snapshots still go out.
      if (--this.timer < 1) {
        if (phase === 'break') {
          this.next();
        } else {
          this.sync(true);
        }
      }
    } else {
      // A table done with the round waits for the others: its paddles move, its puck does not.
      this.tables.forEach(t => (t.done === undefined ? this.play(t) : skate(t.world, 1 / TICK_HZ)));
    }
    if (++this.ticks % SNAP_EVERY === 0) {
      // One buffer per table: transports must not mutate it. The world tick (u16 on the wire)
      // places the obstacles; it stands still in 'ready', 'break' and 'end', like the penguins.
      // Their state travels as ticks since removal, which survive the wrap.
      this.tables.forEach(({ world: w }, i) =>
        this.cast(
          i,
          encodeSnapshot({
            tick: w.tick,
            score: w.score,
            puck: w.puck,
            paddles: w.paddles,
            live: w.live,
            held: w.held,
            left: w.left,
            obs: w.obs.map(({ gone, cast = -1, ...o }) => ({
              ...o,
              since: gone < 0 ? -1 : w.tick - gone,
              cast: cast < 0 ? -1 : w.tick - cast,
            })),
          }),
        ),
      );
    }
  }

  /**
   * Drives tick() with a timer. An accumulator on performance.now() keeps the
   * simulation at TICK_HZ whatever the timer jitter; after a stall at most
   * MAX_CATCH_UP ticks are replayed and the rest of the backlog is dropped.
   * `every` replaces setInterval, e.g. with a Worker-backed timer that
   * background tabs do not throttle.
   */
  public start(every: Every = setEvery): void {
    if (this.halt) {
      return;
    }
    const dt = 1000 / TICK_HZ;
    let last = performance.now();
    let acc = 0;
    this.halt = every(() => {
      const now = performance.now();
      acc += now - last;
      last = now;
      for (let n = 0; acc >= dt && n < MAX_CATCH_UP; n++) {
        this.tick();
        acc -= dt;
      }
      acc %= dt;
    }, dt);
  }

  public stop(): void {
    this.halt?.();
    this.halt = undefined;
  }

  /** A table on the rink of layout(0), in the first scene, for a room nobody joined yet. */
  private empty(): Table {
    const { size, count } = this.rink(0);
    return { world: createWorld(scene(this.rules.arena, 0), size, count, seed()) };
  }

  /** The rink for that many players at a table: layout's, with no obstacles unless the rules want them. */
  private rink(players: number): { size: number; count: number } {
    const r = layout(players);
    return this.rules.obstacles ? r : { ...r, count: 0 };
  }

  /** The scene of the current round: the first one while waiting. */
  private scene(): Arena {
    return scene(this.rules.arena, this.m.round);
  }

  private players(): Player[] {
    return [...this.peers.values()].filter(p => p !== null);
  }

  /** To the players of table i. */
  private cast(i: number, data: string | ArrayBuffer): void {
    this.players().forEach(p => p.t === this.tables[i] && p.conn.send(data));
  }

  /** The match message to the players of table t. */
  private tell(t: Table): void {
    const i = this.tables.indexOf(t);
    this.cast(i, this.told(i));
  }

  /** Every table's score and winner, for a match of several. */
  private boards(): Board[] | undefined {
    const { tables } = this;
    return tables.length > 1
      ? tables.map(({ world, done }) => ({
          score: [...world.score],
          ...(done !== undefined && done >= 0 && { winner: done as Team }),
        }))
      : undefined;
  }

  /**
   * One step of table t: hits, goals and its round won. Goals and boards go out to its players,
   * the boards to everyone else.
   */
  private play(t: Table): void {
    const { rules, m } = this;
    const w = t.world;
    const goal = step(w, 1 / TICK_HZ);
    // Counted in 'wait' too, on stale or missing ranks that nobody sees.
    const p = this.players().find(p => p.t === t && p.info.id === w.hit);
    if (p && p !== t.last) {
      this.add((t.last = p), rules.hit, 'hits');
    }
    if (goal === -1) {
      return;
    }
    // The last toucher scores, or pays for an own goal. Goals nobody touched count for nobody.
    const { last } = t;
    if (last) {
      const own = last.info.team !== goal;
      this.add(last, own ? -rules.ownGoal : rules.goal, own ? undefined : 'goals');
    }
    t.last = undefined;
    const i = this.tables.indexOf(t);
    this.cast(
      i,
      JSON.stringify({
        t: 'goal',
        team: goal,
        score: [...w.score],
        by: last?.info.id,
      } satisfies ServerText),
    );
    const boards = this.boards();
    if (boards) {
      this.tables.forEach(
        (_, j) =>
          j !== i && this.cast(j, JSON.stringify({ t: 'boards', boards } satisfies ServerText)),
      );
    }
    if (m.phase === 'play' && w.score[goal] >= rules.goals) {
      this.finish(t, goal);
    } else if (this.fit(t)) {
      // Served again with more or fewer players than the rink was made for.
      this.tell(t);
    }
  }

  /**
   * Table t is done with the round, won by `winner` (-1: nobody, its players all left): roundWin
   * to each of its winners. The round ends with the last table; until then t's players see
   * their table's result, everyone the boards.
   */
  private finish(t: Table, winner: Team | -1): void {
    t.done = winner;
    t.last = undefined;
    if (winner >= 0) {
      this.order.push(winner as Team);
      this.players().forEach(
        p => p.t === t && p.info.team === winner && this.add(p, this.rules.roundWin),
      );
    }
    if (this.tables.every(t => t.done !== undefined)) {
      this.end();
      return;
    }
    this.tables.forEach((u, i) =>
      this.cast(
        i,
        u === t
          ? this.told(i)
          : JSON.stringify({ t: 'boards', boards: this.boards()! } satisfies ServerText),
      ),
    );
  }

  /**
   * Round over at every table. The team that won the most tables wins it; on a tie, the one that
   * scored the most goals at all tables; then the first to win a table. Every round is played,
   * one scene each: after the last one the match goes to the team with the most rounds won (on a
   * tie, rounds being even, to the last round's). Upset bonus: a smaller team that wins the
   * match gets bigger / smaller times the points.
   */
  private end(): void {
    const { m, rules } = this;
    const tally = [0, 0];
    const goals = [0, 0];
    this.tables.forEach(({ done, world }) => {
      if (done !== undefined && done >= 0) {
        tally[done]++;
      }
      goals[0] += world.score[0];
      goals[1] += world.score[1];
    });
    const lead = tally[1] - tally[0] || goals[1] - goals[0];
    const won: Team = lead ? (+(lead > 0) as Team) : (this.order[0] ?? 0);
    m.wins[won]++;
    const last = m.round >= rules.rounds;
    const [a, b] = m.wins;
    const win = last && a != b ? (+(b > a) as Team) : won;
    if (last) {
      const n = this.teams();
      const k = Math.round(n[1 - win] / n[win]) || 1;
      this.players().forEach(p => p.info.team === win && this.add(p, rules.matchWin * k));
    }
    this.timer = Math.round((last ? rules.endSec : rules.breakSec) * TICK_HZ);
    this.go(last ? 'end' : 'break', win);
  }

  /** rules.bots bots join, as many as the room has seats left for. */
  private summon(): void {
    for (let i = 1; i <= this.rules.bots && this.size < this.rules.players; i++) {
      const b = robot();
      this.bots.set(b, mind());
      this.peers.set(b, null);
      this.join(b, `Bot ${i}`);
    }
  }

  /**
   * The bot that gives its seat to a player: from the bigger team, so the player joins the side
   * that lost it and the teams stay even; the last one summoned on a tie.
   */
  private unseat(players: Player[]): Conn | undefined {
    const n = this.teams();
    const bots = players.filter(p => this.bots.has(p.conn));
    const side = bots.filter(p => p.info.team === (n[1] > n[0] ? 1 : 0));
    return (side.length ? side : bots).at(-1)?.conn;
  }

  /**
   * Each bot moves its mallet, at every tick (see move in bots.ts), and thinks again every THINK
   * ticks: the one of its team nearest its table's puck plays it, the others defend. The bot that
   * plays it already counts as nearer by a third, so two bots do not swap roles at every bounce;
   * a player counts only while its mallet moves, so nobody waits for one who is away.
   */
  private steer(): void {
    const all = this.players();
    for (const p of all) {
      const m = this.bots.get(p.conn);
      if (m) {
        if (this.ticks % THINK == 0) {
          const k = p.t.world.puck;
          const far = ({ conn, paddle: a }: Player) =>
            Math.hypot(k.x - a.x, k.y - a.y) *
            (this.bots.get(conn)?.role === 0 ? 0.7 : this.bots.has(conn) || a.vx || a.vy ? 1 : 99);
          const d = far(p);
          const mates = all.filter(q => q !== p && q.t === p.t && q.info.team === p.info.team);
          think(m, p.paddle, p.t.world, mates.filter(q => far(q) < d).length);
        }
        move(m, p.paddle, p.t.world);
      }
    }
  }

  private join(conn: Conn, name: unknown): void {
    let players = this.players();
    if (players.length >= this.rules.players) {
      // Full of bots, not of people: a player takes a bot's seat. Only a full room of players
      // turns one away.
      const bot = this.bots.has(conn) ? undefined : this.unseat(players);
      if (!bot) {
        conn.send(JSON.stringify({ t: 'full' } satisfies ServerText));
        return;
      }
      this.bots.delete(bot);
      this.disconnect(bot);
      players = this.players();
    }
    // Smallest free id. It doubles as the colour slot: both are freed on leave.
    let id = 0;
    while (players.some(p => p.info.id === id)) {
      id++;
    }
    const n = this.teams();
    const team = n[1] < n[0] ? 1 : 0;
    // The table still playing with the fewest players, the fewest of its team on a tie: past
    // rules.table until the next deal rather than leave anyone out.
    const size = (t: Table) =>
      (t.done !== undefined ? 1e3 : 0) +
      t.world.paddles.length * 2 +
      sides(t.world.paddles)[team] / 64;
    const t = this.tables.reduce((a, b) => (size(b) < size(a) ? b : a));
    const w = t.world;
    // On the current rink; fit() may then respawn everyone on a new one (waiting, or puck served).
    const [x, y] = spawnPoint(team, sides(w.paddles)[team], w.size, standing(w));
    const paddle: Paddle = { id, team, x, y, vx: 0, vy: 0, tx: x, ty: y };
    const info: PlayerInfo = {
      id,
      // Two present players never share a name.
      name: unique(
        cleanName(name) || `Player ${id}`,
        players.map(p => p.info.name),
      ),
      color: `hsl(${Math.round((id * 137.508) % 360)} 80% 55%)`,
      team,
    };
    const player: Player = { conn, info, paddle, t };
    const { phase } = this.m;
    if (phase !== 'wait' && phase !== 'end') {
      // Back in the same match under the same name: the stats come back.
      let r = this.stats.find(r => r.left && r.name === info.name);
      if (r) {
        delete r.left;
      } else {
        this.stats.push((r = fresh(info)));
      }
      player.rank = Object.assign(r, info);
    }
    w.paddles.push(paddle);
    this.peers.set(conn, player);
    this.roster();
    if (this.sync() || this.relay()) {
      return;
    }
    if (this.fit(t)) {
      this.tell(t);
    } else {
      conn.send(this.told(this.tables.indexOf(t)));
    }
  }

  private add(p: Player | undefined, points: number, stat?: 'goals' | 'hits'): void {
    const r = p?.rank;
    // Gone players keep their points, and earn no more.
    if (r && !r.left) {
      if (stat) {
        r[stat]++;
      }
      if (points) {
        const s = this.stats;
        r.points += points;
        s.push(...s.splice(s.indexOf(r), 1));
      }
    }
  }

  /** Players per team, every table. */
  private teams(): number[] {
    return sides(this.players().map(p => p.paddle));
  }

  /**
   * Starts a match once both teams have a player, drops back to 'wait' when one empties: every
   * player back at one table. The final ranking stays up for endSec unless the room empties;
   * `due` ends it.
   * Returns whether the phase changed.
   */
  private sync(due?: boolean): boolean {
    const [a, b] = this.teams();
    const { phase } = this.m;
    const on = a && b;
    if (!due && (on ? phase !== 'wait' : phase === 'wait' || (phase === 'end' && this.size))) {
      return false;
    }
    this.m = idle(this.rules);
    if (on) {
      this.stats = this.players().map(p => (p.rank = fresh(p.info)));
      this.next();
    } else {
      this.seat([this.players()]);
      this.fit(this.tables[0]);
      this.go('wait');
    }
    return true;
  }

  /**
   * Seats each group of players at a table of its own: the first group keeps the first world (its
   * rink is refitted by the caller), the others get a new one. The roster goes out when the
   * tables change.
   */
  private seat(groups: Player[][]): void {
    const was = this.tables;
    this.tables = groups.map((g, i) => {
      const t: Table = i ? this.empty() : { world: was[0].world };
      t.world.paddles = g.map(p => ((p.t = t), p.paddle));
      return t;
    });
    if (was.length > 1 || groups.length > 1) {
      this.roster();
    }
  }

  /**
   * Moves table t onto the rink its players call for, in the scene of the round (the first one
   * while waiting), when that is fair: while waiting, during the countdown, or mid-round while
   * the puck waits at its serve spot (after a goal) and nobody has touched it yet. Paddles
   * respawn on it (see shape), the puck keeps its serve spot, scaled; the score stays, so does
   * the countdown. The icebergs (vortices) take a new place while waiting, keep the round's one
   * otherwise. The caller tells the clients.
   * Returns whether it did.
   */
  private fit(t: Table): boolean {
    const w = t.world;
    const { size, count } = this.rink(w.paddles.length);
    const { phase } = this.m;
    if (
      !(
        phase === 'wait' ||
        phase === 'ready' ||
        (phase === 'play' && !w.live && t.done === undefined)
      ) ||
      (size === w.size && count === w.count && w.arena === this.scene())
    ) {
      return false;
    }
    const { x, y } = w.puck;
    const r = size / w.size;
    this.shape(t, w.score, phase === 'wait' ? seed() : w.seed);
    if (phase === 'play') {
      Object.assign(w.puck, { x: x * r, y: y * r });
    }
    return true;
  }

  /**
   * Table t on the rink for its players (layout), in the scene of the round, at tick 0, where no
   * penguin stands on the centre spot: paddles back to their spawn points, puck served, every
   * obstacle back and intact (a fresh w.obs, sized to the new count), the icebergs (vortices)
   * placed by `seed`, score as given.
   * Returns the paddles per team.
   */
  private shape(t: Table, score: [number, number], seed: number): number[] {
    const w = t.world;
    const { size, count } = this.rink(w.paddles.length);
    const n = [0, 0];
    Object.assign(w, createWorld(this.scene(), size, count, seed), { paddles: w.paddles, score });
    // Off the spots the icebergs of the round cover.
    const obs = standing(w);
    w.paddles.forEach(p => {
      [p.tx, p.ty] = [p.x, p.y] = spawnPoint(p.team, n[p.team]++, size, obs);
    });
    t.last = undefined;
    return n;
  }

  /**
   * Next round, in its scene (see lay), then the readySec countdown (none at 0) before play.
   */
  private next(): void {
    this.m.round++;
    this.order = [];
    this.lay();
    this.timer = Math.round(this.rules.readySec * TICK_HZ);
    this.go(this.timer > 0 ? 'ready' : 'play');
  }

  /**
   * The players dealt to tables anew (see deal), each on the rink for its players (set until the
   * next round), the icebergs (vortices) in a new place: paddles back to their spawn points, puck
   * served, head start for the smaller side. At round start, and on every arrival or departure
   * during its countdown: nothing is played yet. The caller tells the clients.
   */
  private lay(): void {
    this.seat(this.deal());
    const { goals, headStart } = this.rules;
    this.tables.forEach(t => {
      const [a, b] = this.shape(t, [0, 0], seed());
      t.world.score[a < b ? 0 : 1] = Math.min(goals - 1, headStart * Math.abs(a - b));
    });
  }

  /**
   * The players in groups of at most rules.table, as many groups as that takes but no more than
   * the smaller team has players: both teams at every table. Each team shuffled, the bigger one
   * dealt round the tables first, the smaller one going on from where it stopped, so the tables
   * even out (3 + 3 → 2 + 1 and 1 + 2, 4 + 3 → 2 + 2 and 2 + 1). One group: everyone, unshuffled.
   */
  private deal(): Player[][] {
    const all = this.players();
    const byTeam = [0, 1].map(t => all.filter(p => p.info.team === t));
    const k = this.split();
    if (k < 2) {
      return [all];
    }
    const groups: Player[][] = Array.from({ length: k }, () => []);
    byTeam
      .sort((a, b) => b.length - a.length)
      .flatMap(shuffle)
      .forEach((p, i) => groups[i % k].push(p));
    return groups;
  }

  /** How many tables the players call for (see deal). */
  private split(): number {
    const n = this.teams();
    return Math.max(1, Math.min(Math.ceil(this.size / this.rules.table), ...n));
  }

  /** During the countdown, deals again (see lay) when there are or will be several tables. */
  private relay(): boolean {
    const { phase } = this.m;
    if (phase !== 'ready' || (this.tables.length < 2 && this.split() < 2)) {
      return false;
    }
    this.lay();
    this.go(phase);
    return true;
  }

  /**
   * Phase change, broadcast. 'break' and 'end' carry the winner and the ranking at that time,
   * 'ready' the time left (see told).
   */
  private go(phase: Phase, winner?: Team): void {
    Object.assign(this.m, {
      phase,
      left: undefined,
      winner,
      ranking: winner === undefined ? winner : this.ranking(),
    });
    this.tables.forEach((_, i) => this.cast(i, this.told(i)));
  }

  /**
   * The match message as of now, to the players of table i: its rink, and past one table its
   * number and every table's score. In 'ready' it carries the ms left until play: a client
   * counts down from when it gets the message, a joiner mid-countdown included, all of them late
   * by their own latency only, like the 'play' message that ends it. A table done with the round
   * while others play is told 'break', without a round winner yet.
   */
  private told(i: number): string {
    const { m } = this;
    const t = this.tables[i];
    const { arena, size, count, seed } = t.world;
    const out: Match = { ...m, arena, size, count, seed };
    if (m.phase === 'ready') {
      out.left = Math.round((this.timer * 1000) / TICK_HZ);
    }
    const boards = this.boards();
    if (boards) {
      Object.assign(out, { table: i, boards });
    }
    const { done } = t;
    if (done !== undefined && done >= 0) {
      out.won = done as Team;
    }
    if (m.phase === 'play' && done !== undefined) {
      out.phase = 'break';
      out.ranking = this.ranking();
    }
    return JSON.stringify(out);
  }

  /** Everyone who played this match, best points first, then goals, then hits. */
  private ranking(): Rank[] {
    return [...this.stats].sort(
      (a, b) => b.points - a.points || b.goals - a.goals || b.hits - a.hits,
    );
  }

  /** Each joined peer gets the full roster with its own id, and past one table everyone's. */
  private roster(): void {
    const players = this.players();
    const many = this.tables.length > 1;
    const list = players
      .map(p => (many ? { ...p.info, table: this.tables.indexOf(p.t) } : p.info))
      .sort((a, b) => a.id - b.id);
    players.forEach(p =>
      p.conn.send(
        JSON.stringify({ t: 'roster', you: p.info.id, players: list } satisfies ServerText),
      ),
    );
  }
}
