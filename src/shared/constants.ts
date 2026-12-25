import type { Rules } from './types';

// Field units. The table is landscape: team 0 defends the left goal, team 1 the right one.
/** 2.2:1, wider than the 16:9 it was (2000): more room along the play, the same height. */
export const W = 2500;
export const H = 1125;
/**
 * Height of each goal mouth, centred on H / 2: half the end (was 480, 43 %, and 380 before: the
 * user's calls, goals came too rarely, then the bigger mallets covered more of a mouth).
 */
export const GOAL = 560;

/**
 * A real puck: about 0.8 of a mallet across, as on a real table (was 28, a third of that, which
 * looked like a pea in the 3D view).
 */
export const PUCK_R = 60;
/**
 * Radius of the crease, the half-disc in front of each goal, centred on its mouth: only one
 * defender in it stops the puck (see solid in physics.ts). 410 (was 380, 300 before) since the
 * wider goals: a keeper on its arc reaches both posts inside it.
 */
export const CREASE = 410;
/** Mallet radius among obstacles: their layouts are built for it (see arena.ts). */
export const PADDLE_R = 75;
/**
 * Mallet radius on a rink with no obstacles, the default (the user's call: 75 made the game too
 * hard to play). A goalie covers 32 % of the mouth.
 */
export const BIG_R = 90;
/** The mallets' radius on a rink with that many obstacles. */
export const paddleR = (count: number): number => (count ? PADDLE_R : BIG_R);

/** Units per second. */
export const PUCK_MAX_SPEED = 2400;
/**
 * Fast enough to keep up with a quick mouse flick: the own half crossed in about 90 ms. 14400 (was
 * 7200, the user's call: the client used to replay the own mallet on each snapshot, which ran it
 * 2 to 3.5 × faster, and players took that as its speed). No tunnelling: a mallet and the puck
 * close in by at most (14400 + 2400) / 240 = 70 units a step, under the 150 of their contact.
 */
export const PADDLE_MAX_SPEED = 14400;
/**
 * A strike uses the mallet's velocity averaged over about this long, in s. Targets come every 8 to
 * 16 ms and the mallet covers each in a sub-step or two, then waits for the next: its velocity of
 * one sub-step is several times the hand's, or zero.
 */
export const SWING = 0.012;

/** Physics steps per second (fixed step, server or local host). */
export const TICK_HZ = 240;
/** A snapshot goes out every SNAP_EVERY ticks: 240 / 4 = 60 Hz. */
export const SNAP_EVERY = 4;
/**
 * Client render delay of the other paddles, interpolated between snapshots, in ms: about two
 * snapshot intervals. The puck and the own paddle are predicted, drawn in the present.
 */
export const INTERP_DELAY = 35;

/**
 * Network fixed point: a coordinate travels as round(v * SCALE) in a Uint16, so up to
 * 65535 / SCALE = 8191 units: the widest rink, W · MAX_SIZE = 5000, fits.
 */
export const SCALE = 8;

/** The rink's factor on each side, whatever the players (see layout in arena.ts). */
export const MAX_SIZE = 2;

/** Puck hits an iceberg takes before it shatters. A penguin goes on the first hit. */
export const ICEBERG_HP = 3;
/** Ticks from an obstacle's removal to its return in play (10 s). */
export const RESPAWN = 10 * TICK_HZ;
/** Its ghost shows, blocking nothing, for the last GHOST ticks before it returns (3 s). */
export const GHOST = 3 * TICK_HZ;
/** Ticks a genie's spell paralyses the paddle that shot the puck at it (5 s). */
export const STUN = 5 * TICK_HZ;

/**
 * Players in a room by default. A table of 4 costs the host about 2 % of a core and sends each
 * player 60 snapshots of ~70 bytes a second: 16 (4 tables) is far from any limit of either.
 */
export const MAX_PLAYERS = 16;
export const MAX_NAME = 16;

/** Default match rules. */
export const RULES: Rules = {
  arena: ['ice', 'sea', 'desert'],
  rounds: 3,
  goals: 3,
  hit: 1,
  goal: 20,
  ownGoal: 10,
  roundWin: 10,
  matchWin: 30,
  headStart: 1,
  readySec: 3,
  breakSec: 3,
  endSec: 15,
  table: 4,
  players: MAX_PLAYERS,
  bots: 0,
  obstacles: false,
};
