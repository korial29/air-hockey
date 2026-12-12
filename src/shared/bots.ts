import { GOAL, H, PUCK_R, TICK_HZ, W, paddleR } from './constants';
import { clampPaddle, standing } from './physics';
import type { Paddle, World } from './types';

// The bots play like a hand on a mallet: a hand has a top speed and cannot change its speed at
// once, so a bot glides, and can be beaten by a shot it sees too late. What it wants (move) is
// worked out again at every tick, from where the puck is going; what it chose (think: its role,
// where it shoots, how wrong it reads the puck) holds for a sixth of a second.

/** What a bot keeps from one tick to the next. */
export interface Mind {
  /** Its hand's velocity, units per second. */
  vx: number;
  vy: number;
  /** Where it shoots: a point of the far goal line, or its mirror image in a board (a bank shot). */
  ax: number;
  ay: number;
  /** Whether it has chosen where it shoots: until someone touches the puck again. */
  aim: boolean;
  /** How wrong it reads the puck's path, from -1 to 1. */
  e: number;
  /** The puck's velocity as it last saw it. */
  sx: number;
  sy: number;
  /** Teammates nearer the puck: 0 plays it, 1 keeps the goal, the others stand further out. */
  role: number;
  /** Ticks left of the stroke it is in, straight to gx, gy whatever the puck does meanwhile. */
  go: number;
  gx: number;
  gy: number;
}

export const mind = (): Mind => ({
  vx: 0,
  vy: 0,
  ax: 0,
  ay: 0,
  aim: false,
  e: 0,
  sx: 0,
  sy: 0,
  role: 0,
  go: 0,
  gx: 0,
  gy: 0,
});

/** Ticks between two thoughts, a sixth of a second. */
export const THINK = TICK_HZ / 6;
/**
 * The hand's top speed and acceleration on the base rink: the puck leaves a stroke at up to twice
 * the hand's speed, PUCK_MAX_SPEED about.
 */
const SPEED = 1300;
const ACCEL = 16000;
/** It slows down over SPEED / GAIN units before a spot it goes to. */
const GAIN = 10;
/** How far off it may read the y a coming puck crosses its line at, on the base rink. */
const ERR = 150;
/** Its hand is slower when it defends than when it plays the puck: a good shot gets past it. */
const DEFEND = 0.6;
/** How far off the line of its shot the mallet may be when it strikes: 3 degrees of aim. */
const TOL = 7;
/** Ticks a stroke lasts, a seventh of a second. */
const STROKE = TICK_HZ / 7;
/** A puck faster than this toward its goal is blocked, not played. */
const FAST = 500;

const rnd = (): number => Math.random() * 2 - 1;

/** y, bounced between the boards a and b as often as it takes. */
const fold = (y: number, a: number, b: number): number => {
  const l = 2 * (b - a);
  const u = (((y - a) % l) + l) % l;
  return a + (u > l / 2 ? l - u : u);
};

/**
 * A thought: its role, and a new shot. Three lines to the far goal are weighed, the straight one
 * and one off each board, by how far the opponents and the obstacles stand from them, with some
 * chance in it: it shoots where there is room, not always.
 */
export const think = (m: Mind, p: Paddle, w: World, role: number): void => {
  const s = w.size;
  const Y = H * s;
  const k = w.puck;
  if (!m.aim) {
    m.aim = true;
    const gx = (1 - p.team) * W * s;
    const gy = Y / 2 + rnd() * GOAL * s * 0.25;
    const blocks = [
      ...w.paddles.filter(q => q.team != p.team).map(q => ({ ...q, r: paddleR(w.count) })),
      ...standing(w).filter((_, i) => (w.obs[i]?.gone ?? -1) < 0),
    ];
    let best = -1e9;
    for (const y of [gy, 2 * PUCK_R - gy, 2 * (Y - PUCK_R) - gy]) {
      const dx = gx - k.x;
      const dy = y - k.y;
      const l = Math.hypot(dx, dy) || 1;
      // The nearest thing to the line, ahead of the puck; a bank shot is harder: 100 units dearer.
      const room =
        Math.min(
          300,
          ...blocks.map(o => {
            const t = ((o.x - k.x) * dx + (o.y - k.y) * dy) / l;
            return t < 0 ? 300 : Math.abs((o.x - k.x) * dy - (o.y - k.y) * dx) / l - o.r - PUCK_R;
          }),
        ) -
        (y == gy ? 0 : 100) +
        rnd() * 100;
      if (room > best) {
        best = room;
        m.ax = gx;
        m.ay = y;
      }
    }
  }
  m.e = rnd();
  m.sx = k.vx;
  m.sy = k.vy;
  m.role = role;
};

/**
 * A tick: where the bot wants its mallet, then its hand a step that way.
 *
 * - Playing the puck (role 0, the puck free and in its half): a fast puck coming at its goal is
 *   blocked, on its path; a slower one is shot, from behind it on the line to where it aims, going
 *   round it first when the mallet stands ahead of it. By its own goal line, where no mallet fits
 *   behind it, it is swept along the line, away from the mouth.
 * - Otherwise it defends: on the line from the middle of its goal to the puck, close to the goal
 *   for a keeper, further out for the others, and on the path of a puck that comes.
 */
export const move = (m: Mind, p: Paddle, w: World): void => {
  // The mallet's radius, and the paddle-puck contact distance.
  const R = paddleR(w.count);
  const RR = PUCK_R + R;
  const s = w.size;
  const X = W * s;
  const Y = H * s;
  const d = p.team ? -1 : 1;
  const hx = p.team * X;
  // Where the puck will be when the hand can be there, off the boards (drag and obstacles are not
  // read: neither does a player). Its eyes are on the puck, but it goes by the velocity it last
  // saw, up to THINK ticks ago: a puck just hit is read late.
  const k = w.puck;
  m.aim &&= w.hit < 0;
  const at = (t: number) => fold(k.y + m.sy * t, PUCK_R, Y - PUCK_R);
  const t = Math.min(Math.hypot(k.x - p.x, k.y - p.y) / (SPEED * s), 0.4);
  const px = k.x + m.sx * t;
  const py = at(t);
  // The y it crosses x at, read a little wrong; where it is now if it is not going there.
  const cross = (x: number) => {
    const u = (x - k.x) / m.sx;
    return u > 0 && u < 2 ? at(u) + m.e * ERR * s : k.y;
  };
  const coming = -m.sx * d;
  let x: number;
  let y: number;
  let v = SPEED * s;
  if (m.go-- > 0) {
    x = m.gx;
    y = m.gy;
  } else if (!m.role && w.held < 0 && (X / 2 - px) * d > -PUCK_R / 2) {
    if (coming > FAST * s) {
      // Blocked from where the mallet stands, or from behind the puck when it has gone past.
      x = (p.x - k.x) * d < -RR ? p.x : k.x - d * 3 * RR;
      y = cross(x);
    } else {
      let ux = m.ax - px;
      let uy = m.ay - py;
      if ((px - hx) * d < RR + R) {
        ux = 0.4 * d;
        uy = py < Y / 2 ? -1 : 1;
      }
      const l = Math.hypot(ux, uy);
      ux /= l;
      uy /= l;
      // The spot behind the puck, and the mallet seen from the puck: along the shot and across.
      const [bx, by] = clampPaddle(p.team, px - ux * (RR + 50), py - uy * (RR + 50), s, R);
      const along = (p.x - px) * ux + (p.y - py) * uy;
      const side = (p.x - px) * uy - (p.y - py) * ux;
      // Behind it and on the line, within TOL (the puck leaves along the line of the two centres):
      // the stroke. Or as near as a board lets it, when the puck would not go back.
      const lined = along < -RR * 0.5 && Math.abs(side) < TOL;
      if (lined || (Math.hypot(p.x - bx, p.y - by) < 20 && (px - p.x) * d > 0)) {
        if (!lined) {
          ux = (px - p.x) / RR;
          uy = (py - p.y) / RR;
        }
        m.go = STROKE;
        x = m.gx = px + ux * RR;
        y = m.gy = py + uy * RR;
      } else if (along > -RR * 0.3 && Math.abs(side) < RR + 30) {
        // Ahead of it: round it, on the side the mallet is on, the other one when a board is there.
        const g = side < 0 ? -1 : 1;
        const round = (g: number) => py - g * ux * (RR + 70) - uy * 30;
        const o = Math.abs(round(g) - Y / 2) > Y / 2 - R ? -g : g;
        x = px + o * uy * (RR + 70) - ux * 30;
        y = round(o);
      } else {
        x = bx;
        y = by;
      }
    }
  } else {
    // A keeper on an arc inside its crease (300 units), the one who plays the puck further out.
    const r = (m.role == 1 ? 230 : m.role ? 760 : 520) * s;
    const l = Math.hypot(px - hx, py - Y / 2) || 1;
    x = hx + ((px - hx) / l) * r;
    y = Y / 2 + ((py - Y / 2) / l) * r;
    v *= DEFEND;
    if (coming > FAST * s * 0.6) {
      const G = (GOAL * s) / 2 + PUCK_R;
      y = Math.max(Y / 2 - G, Math.min(Y / 2 + G, cross(x)));
    }
  }
  [x, y] = clampPaddle(p.team, x, y, s);
  // The hand: toward the spot at up to v, slowing down as it gets there, its velocity changing
  // by ACCEL at most. The mallet goes where the hand is a tick on, at the hand's speed (p.top).
  let wx = (x - p.x) * GAIN;
  let wy = (y - p.y) * GAIN;
  const n = Math.hypot(wx, wy);
  if (n > v) {
    wx *= v / n;
    wy *= v / n;
  }
  const ax = wx - m.vx;
  const ay = wy - m.vy;
  const a = Math.hypot(ax, ay);
  const f = Math.min(1, (ACCEL * s) / TICK_HZ / (a || 1));
  m.vx += ax * f;
  m.vy += ay * f;
  p.top = Math.hypot(m.vx, m.vy);
  [p.tx, p.ty] = clampPaddle(p.team, p.x + m.vx / TICK_HZ, p.y + m.vy / TICK_HZ, s);
};
