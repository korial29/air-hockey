// Canvas drawing in field units, over the 3D view (three.ts): the HUD bands, the round messages
// and the end-of-match stadium; and each scene's rink surface, painted once for the 3D table.
import { CREASE, GOAL, H, W } from '../shared/constants';
import type { PlayerInfo, Rank, Team } from '../shared/types';
import type { MatchState } from './index';
import { BOT, CH, SIDE, TOP, byTeam, flow, podium, rnd, shown } from './util';

let c: CanvasRenderingContext2D;
/** Base font size in field units, never under 12 CSS px. */
let f: number;
/** Rink size factor: world units per base unit. */
let u = 1;

/**
 * Starts a frame: the helpers below draw on ctx, font is the base font size, size the rink size
 * factor (World.size).
 */
export const pen = (ctx: CanvasRenderingContext2D, font: number, size = 1) => {
  c = ctx;
  f = font;
  u = size;
};

/** Fills the current path with color. */
const fills = (color: string | CanvasGradient) => {
  c.fillStyle = color;
  c.fill();
};

/** Strokes the current path, w wide. */
const strokes = (color: string, w: number) => {
  c.strokeStyle = color;
  c.lineWidth = w;
  c.stroke();
};

const rect = (x: number, y: number, w: number, h: number, color: string) => {
  c.fillStyle = color;
  c.fillRect(x, y, w, h);
};

export const circle = (x: number, y: number, r: number, color: string) => {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, 7);
  c.fill();
};

export const text = (
  s: string,
  x: number,
  y: number,
  size = f,
  align: CanvasTextAlign = 'center',
  color = '#fff',
  max?: number,
) => {
  c.font = `bold ${size}px sans-serif`;
  c.textAlign = align;
  c.fillStyle = color;
  c.fillText(s, x, y, max);
};

const width = (s: string, size: number) => {
  c.font = `bold ${size}px sans-serif`;
  return c.measureText(s).width;
};

/** Polyline through x, y pairs. */
const line = (color: string, w: number, ...p: number[]) => {
  c.lineCap = 'round';
  c.beginPath();
  for (let i = 0; i < p.length; i += 2) {
    c.lineTo(p[i], p[i + 1]);
  }
  strokes(color, w);
};

/**
 * Fills the current path with color, then with a gradient on top: stops are [offset, color]
 * pairs, so one overlay shades any player colour (light on one side, shadow on the other).
 */
const fill = (color: string, g: CanvasGradient, ...stops: [number, string][]) => {
  fills(color);
  stops.forEach(([o, s]) => g.addColorStop(o, s));
  fills(g);
};

/** A sphere: lit from the top left. */
const ball = (x: number, y: number, r: number, color: string) => {
  c.beginPath();
  c.arc(x, y, r, 0, 7);
  fill(
    color,
    c.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r),
    [0, '#fffa'],
    [0.45, '#fff0'],
    [1, '#0007'],
  );
};

/** A soft contact shadow on the floor. */
const shadow = (x: number, y: number, rx: number, ry: number, color = '#0008') => {
  c.save();
  c.translate(x, y);
  c.scale(1, ry / rx);
  c.beginPath();
  c.arc(0, 0, rx, 0, 7);
  fill('#0000', c.createRadialGradient(0, 0, 0, 0, 0, rx), [0, color], [1, '#0000']);
  c.restore();
};

const ring = (x: number, y: number, r: number, color: string, w: number) => {
  c.beginPath();
  c.arc(x, y, r, 0, 7);
  strokes(color, w);
};

const ICE_LINE = '#d8404a66';
const ICE_BLUE = '#2f6fd466';
const ROPE = '#d9bf86';
/** Zellige tiles: cobalt, turquoise, terracotta, white. */
const ZELLIGE = ['#1f4fa8', '#1aa3a3', '#c4532d', '#f4ecd8'];

/** Adds an n-pointed star to the path: points at r, notches at r · k, turned by a. */
const star = (x: number, y: number, r: number, n: number, k: number, a = 0) => {
  for (let j = 0; j < n * 2; j++) {
    const d = j & 1 ? r * k : r;
    const b = a + (j * Math.PI) / n;
    c[j ? 'lineTo' : 'moveTo'](x + Math.cos(b) * d, y + Math.sin(b) * d);
  }
  c.closePath();
};

/**
 * A zellige tile at x, y, its look taking turns with n: diamonds of three colours, a small white
 * star.
 */
const tile = (x: number, y: number, n: number) => {
  const w = n % 4 > 2;
  c.beginPath();
  star(x, y, w ? 6 : 8, w ? 8 : 4, w ? 0.5 : 0.71);
  fills(ZELLIGE[n % 4]);
};

/** Clips to the rink, base rink coordinates. */
const clip = () => {
  c.save();
  c.beginPath();
  c.rect(0, 0, W, H);
  c.clip();
};

/** A red and white buoy, seen from above. */
const buoy = (x: number, y: number) => {
  circle(x, y, 15, '#d8402e');
  circle(x, y, 7, '#fff');
};

/**
 * The sea, in base rink coordinates: deep water at the boards, turquoise in the middle, caustics,
 * foam along the boards, a rope with buoys for the centre line and circle, a ship's rail for boards
 * and wooden goals with a rope net. The moving waves are drawn per frame.
 */
const sea = () => {
  clip();
  fill(
    '#0b4d6e',
    c.createRadialGradient(W / 2, H / 2, H / 5, W / 2, H / 2, W * 0.6),
    [0, '#29b2c2'],
    [1, '#29b2c200'],
  );
  fill('#0000', c.createLinearGradient(0, 0, W, H), [0.3, '#fff0'], [0.4, '#fff1'], [0.5, '#fff0']);
  // Caustics: a web of short light arcs, the same every frame.
  c.beginPath();
  for (let i = 0; i < 160; i++) {
    const x = rnd(i + 500) * W;
    const y = rnd(i + 550) * H;
    const r = 30 + rnd(i + 600) * 60;
    const a = rnd(i + 650) * 7;
    c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    c.arc(x, y, r, a, a + 1 + rnd(i + 700));
  }
  strokes('#c4f6ff2a', 3);
  // Shallows in front of the goals, a rope with buoys across the middle.
  for (const x of [0, W]) {
    circle(x, H / 2, GOAL / 2 + 20, '#9ff3e826');
  }
  for (const d of [[], [12, 12]]) {
    c.setLineDash(d);
    line(d[0] ? '#8a6a3a' : ROPE, 8, W / 2, 0, W / 2, H);
    ring(W / 2, H / 2, 160, d[0] ? '#8a6a3a' : ROPE, 8);
  }
  c.setLineDash([]);
  for (let i = 0; i < 8; i++) {
    buoy(W / 2 + Math.cos(i * 0.785) * 160, H / 2 + Math.sin(i * 0.785) * 160);
    const y = (i * H) / 8 + 70;
    if (Math.abs(y - H / 2) > 200) {
      buoy(W / 2, y);
    }
  }
  // Foam along the boards: a white band and bubbles.
  line('#ffffff55', 40, 0, 0, W, 0, W, H, 0, H, 0, 0);
  c.beginPath();
  for (let i = 0; i < 240; i++) {
    const t = rnd(i + 750);
    const d = 4 + rnd(i + 800) * 30;
    const e = i % 4;
    const x = e > 1 ? (e & 1 ? W - d : d) : t * W;
    const y = e > 1 ? t * H : e ? H - d : d;
    const s = 2 + rnd(i + 850) * 6;
    c.moveTo(x + s, y);
    c.arc(x, y, s, 0, 7);
  }
  fills('#fffc');
  c.restore();
};

/**
 * The desert, in base rink coordinates: golden sand, lighter in the middle, ripples along the
 * wind; a tiled centre line and circle round an eight-pointed star; carved sandstone boards with a
 * band of zellige; Moorish horseshoe arches for goals, a mashrabiya lattice behind. The blowing
 * sand is drawn per frame.
 */
const desert = () => {
  clip();
  fill(
    '#ddb064',
    c.createRadialGradient(W / 2, H / 2, H / 4, W / 2, H / 2, W * 0.6),
    [0, '#f2d08e'],
    [1, '#f2d08e00'],
  );
  // Ripples along the wind: a lit edge over a shaded one.
  for (const [o, color] of [
    [0, '#a8702e40'],
    [-3, '#fff8e055'],
  ] as const) {
    c.beginPath();
    for (let i = 0; i < 150; i++) {
      const x = rnd(i + 3000) * W;
      const y = rnd(i + 3200) * H + o;
      const s = 18 + rnd(i + 3400) * 26;
      c.moveTo(x, y);
      c.bezierCurveTo(x + s, y - s * 0.4, x + s * 2, y + s * 0.4, x + s * 3, y);
    }
    strokes(color, 3);
  }
  // The centre circle's band round an eight-pointed star (its tiles go with the boards').
  ring(W / 2, H / 2, 160, '#9a642c55', 24);
  for (let k = 0; k < 2; k++) {
    c.beginPath();
    star(W / 2, H / 2, 110 - k * 40, 8, 0.77, k * 0.39);
    fills(ZELLIGE[k]);
  }
  circle(W / 2, H / 2, 30, ZELLIGE[3]);
  circle(W / 2, H / 2, 14, ZELLIGE[2]);
  c.restore();
  // Zellige along the centre line and round the centre circle.
  for (let n = 0, v = 14; v < H; n++, v += 28) {
    if (v > 40 && v < H / 2 - 170) {
      tile(W / 2, v, n);
      tile(W / 2, H - v, n);
    }
    if (n < 16) {
      const x = Math.cos(n / 5.1) * 160;
      const y = Math.sin(n / 5.1) * 160;
      tile(W / 2 + x, H / 2 + y, n);
      tile(W / 2 - x, H / 2 - y, n);
    }
  }
};

/**
 * The rink, in base rink coordinates. Ice: pale ice with a sheen and skate marks, faded hockey
 * markings, blue boards, red-framed nets. Sea, desert: see sea, desert. Classic: the dark table.
 * Markings, boards and nets scale with the rink, so the picture is the same at any size, line
 * widths included; only the skate marks are skater-sized: more of them, smaller, as it grows.
 */
const paint = (arena: string) => {
  if (arena == 'sea') {
    return sea();
  }
  if (arena == 'desert') {
    return desert();
  }
  if (arena != 'ice') {
    rect(0, 0, W, H, '#0d2233');
    ring(W / 2, H / 2, 150, '#fff4', 6);
    line('#fff4', 6, W / 2, 0, W / 2, H);
    return;
  }
  clip();
  // Diagonal sheen bands, a bluer tint toward the boards.
  fill(
    '#e6f2f9',
    c.createLinearGradient(0, 0, W, H),
    [0.2, '#fff0'],
    [0.32, '#fff9'],
    [0.42, '#fff0'],
    [0.62, '#fff6'],
    [0.68, '#fff0'],
  );
  fill(
    '#0000',
    c.createRadialGradient(W / 2, H / 2, H / 3, W / 2, H / 2, W * 0.6),
    [0, '#9cc8e000'],
    [1, '#9cc8e099'],
  );
  // Skate marks: short arcs, the same every frame.
  c.beginPath();
  for (let i = 0; i < Math.round(40 * u * u); i++) {
    const x = rnd(i) * W;
    const y = rnd(i + 50) * H;
    const r = (90 + rnd(i + 99) * 320) / u;
    const a = rnd(i + 150) * 7;
    c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    c.arc(x, y, r, a, a + 0.2 + rnd(i + 200) * 0.5);
  }
  strokes('#a3c9de', 2);
  // Hockey markings, faded: red centre line, blue lines, centre and faceoff circles, creases.
  line(ICE_LINE, 12, W / 2, 0, W / 2, H);
  line(ICE_BLUE, 16, W * 0.3, 0, W * 0.3, H);
  line(ICE_BLUE, 16, W * 0.7, 0, W * 0.7, H);
  ring(W / 2, H / 2, 160, ICE_BLUE, 8);
  circle(W / 2, H / 2, 14, ICE_BLUE);
  for (let i = 0; i < 4; i++) {
    const x = W / 2 + (i & 1 ? 1 : -1) * W * 0.36;
    const y = H / 2 + (i & 2 ? 1 : -1) * H * 0.3;
    ring(x, y, 100, ICE_LINE, 6);
    circle(x, y, 12, ICE_LINE);
  }
  for (const x of [0, W]) {
    circle(x, H / 2, CREASE, '#5aa8e833');
    ring(x, H / 2, CREASE, ICE_LINE, 6);
  }
  c.restore();
};

/**
 * The rink surface of an arena, px pixels wide, for the 3D view to lay on its table: markings, sheen,
 * creases; the boards and goals are the table's own.
 */
export const surface = (arena: string, px: number): HTMLCanvasElement => {
  const ctx = c;
  const img = document.createElement('canvas');
  img.width = px;
  img.height = Math.round((px * H) / W);
  c = img.getContext('2d')!;
  c.scale(px / W, px / W);
  paint(arena);
  if (arena != 'ice') {
    // The creases (the ice paints its own): a light half-disc, dashed.
    clip();
    c.setLineDash([24, 18]);
    for (const x of [0, W]) {
      circle(x, H / 2, CREASE, '#ffffff14');
      ring(x, H / 2, CREASE, '#fff6', 5);
    }
    c.restore();
  }
  c = ctx;
  return img;
};

/** Covers the rink (in rink coordinates) with color, label in the middle. */
export const veil = (color: string, label = '') => {
  rect(0, 0, W, H, color);
  text(label, W / 2 + 5, H / 2 + 5, f * 2, 'center', '#0006');
  text(label, W / 2, H / 2, f * 2);
};

/**
 * The waiting screen over the rink, in rink coordinates: the logo (once loaded), bobbing a little,
 * then what the match waits for and how many stand on each side.
 */
export const welcome = (logo: HTMLImageElement, say: string, teams: string, now: number) => {
  rect(0, 0, W, H, '#08131dcc');
  const w = Math.min(W * 0.55, H * 1.3);
  if (logo.complete && logo.naturalWidth) {
    c.drawImage(logo, (W - w) / 2, H * 0.1 + Math.sin(now / 600) * H * 0.01, w, (w * 3) / 8);
  }
  const s = Math.max(f * 1.2, 52);
  text(say, W / 2, H * 0.7, s, 'center', '#fff', W * 0.9);
  text(teams, W / 2, H * 0.7 + s * 1.5, s * 0.8, 'center', '#fc3', W * 0.9);
};

/**
 * The countdown over the rink centre, in rink coordinates: q goes 0 → 1 over each label, which
 * pops in big, settles, then swells and fades out. About 40 % of the rink height: some 80 CSS px
 * on a 343 px wide phone.
 */
export const countdown = (label: string, q: number, color = '#fff') => {
  const z = H * 0.42 * (1 + 0.4 * q + 0.5 * (1 - q) ** 8);
  c.globalAlpha = 1 - q * q;
  text(label, W / 2 + z / 30, H / 2 + z / 30, z, 'center', '#0006', W * 0.9);
  // A thick navy outline: readable on the white ice as on the dark classic table.
  c.strokeStyle = '#0d2240';
  c.lineWidth = z / 9;
  c.lineJoin = 'round';
  c.strokeText(label, W / 2, H / 2, W * 0.9);
  text(label, W / 2, H / 2, z, 'center', color, W * 0.9);
  c.globalAlpha = 1;
};

const side = (t?: Team) => (t ? 'Right' : 'Left');

/**
 * Round message, past one table: who won the receiver's table while the others play, and those
 * tables' scores; then who won the round, the rounds won.
 */
const result = ({ round, winner, won, table = 0, boards, wins = [0, 0] }: Partial<MatchState>) =>
  winner == null
    ? [
        `${side(won)} wins table ${table + 1}`,
        'Waiting for ' +
          (boards ?? [])
            .map((b, i) => (b.winner == null ? `table ${i + 1} ${b.score.join(':')}` : ''))
            .filter(Boolean)
            .join(', '),
      ]
    : [`${side(winner)} wins round ${round}`, `Left ${wins.join(' – ')} Right`];

/** Past one table: which one, of how many. */
const at = ({ table, boards }: Partial<MatchState>) =>
  boards ? ` · table ${(table ?? 0) + 1}/${boards.length}` : '';

/**
 * Each team in its band beside its goal (WIDE, a phone on its side): its score, a dot per round
 * (lit for each one won), its roster; the round and the target at the foot of the left band (the
 * full screen button sits at the foot of the right one); the messages over the rink, on a dark
 * pill that reads on the ice as on the sand.
 */
const bands = (
  players: PlayerInfo[],
  you: number,
  score: string,
  label: string,
  m: Partial<MatchState>,
) => {
  const { phase, round = 0, rounds = 0, goals, wins = [0, 0] } = m;
  const lh = f * 1.1;
  const on = phase == 'play' || phase == 'ready';
  // Rows left for names under the dots, above the foot lines.
  const rows = Math.max(1, Math.floor((H - f * 9) / lh));
  byTeam(players).forEach((team, t) => {
    const x0 = t ? SIDE + W : 0;
    const cx = x0 + SIDE / 2;
    text(side(t as Team), cx, f, f, 'center', '#fff8');
    text(score.split(' : ')[t] ?? '', cx, f * 3.2, Math.max(f * 2.5, 90), 'center');
    for (let i = 0; i < rounds; i++) {
      circle(cx + (i - (rounds - 1) / 2) * f, f * 5.2, f / 3, i < wins[t] ? '#fc3' : '#fff3');
    }
    team.forEach((p, i) => {
      const y = f * 6.6 + i * lh;
      if (i < rows - 1 || team.length == rows) {
        circle(x0 + f * 0.7, y, f / 3, p.color);
        text(p.name, x0 + f * 1.3, y, f, 'left', p.id == you ? '#fc3' : '#fff', SIDE - f * 1.6);
      } else if (i == rows - 1) {
        text(`+${team.length - i}`, x0 + f * 1.3, y, f, 'left', '#fff8');
      }
    });
  });
  if (on) {
    text(`Round ${round}/${rounds}`, SIDE / 2, H - f * 2.2, f, 'center', '#fffb', SIDE - f / 2);
    text(`first to ${goals}${at(m)}`, SIDE / 2, H - f, f, 'center', '#fffb', SIDE - f / 2);
  }
  const pill = (s: string, y: number, size: number) => {
    const w = width(s, size) + size;
    rect(SIDE + (W - w) / 2, y - size * 0.8, w, size * 1.6, '#08131dcc');
    text(s, SIDE + W / 2, y, size, 'center', label ? '#fc3' : '#fff', W - f);
  };
  const [say, sub] = label || phase != 'break' ? [label] : result(m);
  if (say) {
    pill(say, H * 0.3, Math.max(f * 1.3, 60));
  }
  if (sub) {
    pill(sub, H * 0.3 + Math.max(f * 2.4, 110), f);
  }
};

/**
 * Score and round line in the band above the rink, team rosters in the band below; on WIDE, the
 * bands beside the rink instead (see bands).
 */
export const hud = (
  players: PlayerInfo[],
  you: number,
  score: string,
  label: string,
  m: Partial<MatchState>,
  wide = false,
) => {
  if (wide) {
    bands(players, you, score, label, m);
    return;
  }
  const { phase, round = 0, rounds, goals, wins = [0, 0] } = m;
  const brk = phase == 'break';
  const [won, sub] = result(m);
  text(brk ? won : score, W / 2, TOP * 0.36, Math.max(f * 1.5, 90), 'center', '#fff', W - f * 2);
  text(
    label ||
      (brk
        ? sub
        : phase == 'play' || phase == 'ready'
          ? `Round ${round}/${rounds} · ${wins.join('–')} · first to ${goals}${at(m)}`
          : ''),
    W / 2,
    TOP * 0.8,
    Math.max(f, 45),
    'center',
    label ? '#fc3' : '#fffb',
    W - f,
  );
  // Left team from the left edge, Right team mirrored from the right edge, dots outside.
  const lh = f * 1.1;
  const teams = byTeam(players).map((team, t) => {
    const ws = [side(t as Team), ...team.map(p => p.name)].map(
      (s, i) => width(s, f) + f * (i ? 1.6 : 0.7),
    );
    return [team, ws, flow(ws, W / 2 - f * 3, Math.max(1, Math.floor(BOT / lh - 0.2)))] as const;
  });
  // Rows in use, centred in the band.
  const used = Math.max(...teams.map(([, , at]) => at[at.length - 1][1])) + 1;
  const y0 = TOP + H + (BOT - used * lh + lh) / 2;
  teams.forEach(([team, ws, at], t) => {
    const put = (s: string, x: number, row: number, color = '#fff8', max?: number) =>
      text(s, t ? W - x : x, y0 + row * lh, f, t ? 'right' : 'left', color, max);
    at.forEach(([x, row], i) => {
      const p = team[i - 1];
      x += f / 2;
      if (p) {
        circle(t ? W - x - f / 3 : x + f / 3, y0 + row * lh, f / 3, p.color);
        put(p.name, x + f * 0.9, row, p.id == you ? '#fc3' : '#fff', W / 2 - f * 4);
      } else {
        put(side(t as Team), x, row);
      }
    });
    const [x, row] = at[at.length - 1];
    if (at.length < ws.length) {
      put(`+${ws.length - at.length}`, x + ws[at.length - 1] + f / 2, row);
    }
  });
};

/** End of match, full canvas: stadium at night, podium of the top scorers, points ranking. */
export const stadium = (ranking: Rank[], winner: Team | undefined, now: number) => {
  const u = Math.max(f, 80);
  const crowd = ranking.map(r => r.color);
  const pick = (i: number) => crowd[i % (crowd.length + 3)] ?? '#3b4870';
  // Night sky, lighter toward the horizon.
  for (let i = 0; i < 24; i++) {
    rect(0, (i * CH) / 24, W, CH / 24 + 1, `hsl(226 50% ${3 + i * 0.6}%)`);
  }
  // Stands: rows of spectators in the players' colours, bobbing.
  const s1 = CH * 0.66;
  c.globalAlpha = 0.5;
  for (let j = 0, y = CH * 0.33; y < s1; j++, y += 34) {
    rect(0, y - 17, W, 34, j % 2 ? '#0c1630' : '#101d3d');
    for (let i = 0, x = (j % 2) * 15 + 10; x < W; i++, x += 30) {
      circle(x, y + Math.sin(now / 150 + i * 2 + j) * 3, 10, pick(i * 7 + j * 13 + i * j));
    }
  }
  c.globalAlpha = 1;
  rect(0, s1, W, CH, '#14213b');
  rect(0, s1, W, 12, '#2b3d68');
  // Floodlight heads above the stands; their beams are drawn last, over the podium.
  const lamps = [0.1, 0.36, 0.64, 0.9].map(v => v * W);
  for (const x of lamps) {
    const y = CH * 0.25;
    circle(x, y, 60, '#fff2');
    for (let i = 0; i < 8; i++) {
      circle(x - 27 + (i % 4) * 18, y - 9 + (i >> 2) * 18, 7, '#fffbe6');
    }
  }

  text(
    `🏆 ${winner == null ? 'Match over' : side(winner) + ' team wins'}`,
    W / 2,
    u * 1.1,
    u * 1.5,
    'center',
    '#fff',
    W - u,
  );
  // The winning team's players, in their colours, squeezed to fit the width.
  const v = Math.max(f, 50);
  const team = ranking.filter(r => r.team == winner && !r.left);
  const ws = team.map(r => width(r.name, v) + v);
  const z = Math.min(1, (W - v * 2) / ws.reduce((a, b) => a + b, 0));
  let x = W / 2 - (ws.reduce((a, b) => a + b, -v) * z) / 2;
  team.forEach((r, i) => {
    text(r.name, x, u * 2.4, v, 'left', r.color, (ws[i] - v) * z);
    x += ws[i] * z;
  });

  // Podium left of the ranking: 1st in the middle and highest, 2nd left, 3rd right.
  const pw = Math.min(W * 0.36, f * 12);
  const sw = Math.min(u * 5, (W - pw) / 3.4);
  const top = podium(ranking);
  const med = ['#fc3', '#cfd6df', '#cd7f32'];
  // One stepped block seen from the front, slightly above: the top faces recede toward a single
  // vanishing point above the centre step, and the shading spans the whole front, so the three
  // steps read as one piece. Side steps first, the centre step is drawn over them.
  const d = sw * 0.16;
  const pc = (W - pw) / 2;
  const at = (i: number) => pc + [0, -1, 1][i] * sw;
  const ys = [3.4, 2.7, 2.2].map(h => CH - u * (0.4 + h));
  const back = (x: number) => pc + (x - pc) * 0.88;
  for (const i of top[0] ? [1, 2, 0] : []) {
    const m = at(i);
    const y = ys[i];
    const l = m - sw / 2;
    c.beginPath();
    c.moveTo(l, y);
    c.lineTo(back(l), y - d);
    c.lineTo(back(l + sw), y - d);
    c.lineTo(l + sw, y);
    fill('#f4f7fb', c.createLinearGradient(0, y - d, 0, y), [0, '#fff0'], [1, '#b8c4d688']);
    c.beginPath();
    c.rect(l, y, sw, CH - y);
    fill(
      '#d6deea',
      c.createLinearGradient(pc - sw * 1.5, 0, pc + sw * 1.5, 0),
      [0, '#0005'],
      [0.25, '#fff3'],
      [0.5, '#fff0'],
      [1, '#0005'],
    );
    fill('#0000', c.createLinearGradient(0, ys[0], 0, CH), [0, '#0000'], [1, '#0006']);
    rect(l, y + u * 0.14, sw, u * 0.16, med[i]);
    line('#fff', 4, l, y, l + sw, y);
    // Embossed rank: dark below right, light above left.
    const n = i + 1 + '';
    const ny = y + u * 0.95;
    text(n, m + 4, ny + 4, u * 1.1, 'center', '#0004');
    text(n, m - 2, ny - 2, u * 1.1, 'center', '#fff');
    text(n, m, ny, u * 1.1, 'center', '#2a4170');
    const r = top[i];
    if (r) {
      text(
        `${r.goals} goal${r.goals == 1 ? '' : 's'}`,
        m,
        ny + u * 0.9,
        f,
        'center',
        '#2a4170',
        sw,
      );
    }
  }
  // The players, once every block is drawn, about 6.5 heads tall: shadow, shoes, legs, shirt in
  // the player's colour, arms, neck, head with hair, and the medal hanging on the chest.
  // The winner sways both arms up; the others wave with their outer arm.
  const q = u * 1.2;
  top.forEach((r, i) => {
    if (!r) {
      return;
    }
    const m = at(i);
    const g = ys[i] - d / 2;
    const hp = g - q * 1.45;
    const sh = hp - q * 1.2;
    const hy = sh - q * 0.42;
    const skin = ['#f1c7a0', '#d9a273', '#a86d43', '#6b4429'][r.id % 4];
    const wave = Math.sin(now / 190 + i * 2);
    shadow(m, g, q * 0.6, d * 0.3);
    rect(m - q * 0.27, hp - q * 0.1, q * 0.54, q * 0.3, '#2b3446');
    for (const e of [-1, 1]) {
      line('#2b3446', q * 0.26, m + e * q * 0.14, hp, m + e * q * 0.15, g - q * 0.12);
      line(
        '#fff2',
        q * 0.06,
        m + e * q * 0.14 - q * 0.06,
        hp,
        m + e * q * 0.15 - q * 0.06,
        g - q * 0.14,
      );
      ball(m + e * q * 0.18, g - q * 0.07, q * 0.11, '#1d2433');
    }
    c.beginPath();
    c.moveTo(m - q * 0.4, sh);
    c.lineTo(m + q * 0.4, sh);
    c.lineTo(m + q * 0.29, hp + q * 0.05);
    c.lineTo(m - q * 0.29, hp + q * 0.05);
    fill(
      r.color,
      c.createLinearGradient(m - q * 0.4, 0, m + q * 0.4, 0),
      [0, '#0006'],
      [0.3, '#fff4'],
      [0.55, '#fff0'],
      [1, '#0007'],
    );
    for (const e of [-1, 1]) {
      const sx = m + e * q * 0.36;
      const sy = sh + q * 0.08;
      const up = !i || e == (i == 1 ? -1 : 1);
      const sway = up ? (i ? wave * 0.18 : wave * 0.1) : wave * 0.02;
      const [ex, ey, hx, hy2] = up
        ? [
            m + e * q * (i ? 0.62 : 0.6 + sway / 2),
            sh + q * (i ? 0.02 : -0.32),
            m + e * q * (0.72 + sway),
            sh - q * (i ? 0.48 : 0.86),
          ]
        : [m + e * q * 0.47, sh + q * 0.62, m + e * q * (0.5 + sway), sh + q * 1.12];
      line(skin, q * 0.15, sx, sy, ex, ey, hx, hy2);
      line(r.color, q * 0.21, sx, sy, (sx + ex) / 2, (sy + ey) / 2);
      ball(hx, hy2, q * 0.09, skin);
    }
    rect(m - q * 0.07, sh - q * 0.14, q * 0.14, q * 0.16, skin);
    c.save();
    c.translate(m, hy);
    c.scale(1, 1.15);
    ball(0, 0, q * 0.25, skin);
    c.beginPath();
    c.arc(0, -q * 0.02, q * 0.26, 3.3, 6.1);
    fills(['#2b1d14', '#5a3a22', '#c89a4a', '#111'][r.id % 4]);
    c.restore();
    for (const e of [-1, 1]) {
      circle(m + e * q * 0.08, hy + q * 0.01, q * 0.03, '#222');
    }
    c.beginPath();
    c.arc(m, hy + q * 0.06, q * 0.09, 0.4, 2.7);
    strokes('#6a2a1a', q * 0.03);
    line('#c22', q * 0.07, m - q * 0.2, sh + q * 0.02, m, sh + q * 0.52);
    line('#2a5bd7', q * 0.07, m + q * 0.2, sh + q * 0.02, m, sh + q * 0.52);
    ball(m, sh + q * 0.62, q * 0.17, med[i]);
    text(r.name, m, hy - q * 0.7, f, 'center', '#fff', sw);
  });

  // Floodlight beams sweeping slowly over the podium, added on top so they light it.
  c.globalCompositeOperation = 'lighter';
  lamps.forEach((x, j) => {
    const y = CH * 0.25;
    const aim = pc + (x - pc) * 0.35 + Math.sin(now / 1800 + j * 1.7) * sw * 0.9;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(aim - 130, CH);
    c.lineTo(aim + 130, CH);
    fill('#0000', c.createLinearGradient(0, y, 0, CH), [0, '#fff3'], [1, '#fff1']);
  });
  c.globalCompositeOperation = 'source-over';
  // Confetti: a light rain, each piece flipping (its width) as it drifts down.
  for (let i = 0; i < 70; i++) {
    const w = 10 * Math.abs(Math.cos(now / 260 + i));
    rect(
      ((i * 397 + Math.sin(now / 700 + i) * 40) % W) - w / 2,
      (i * 233 + now * (0.02 + (i % 5) * 0.008)) % CH,
      w + 1,
      8,
      pick(i * 5),
    );
  }

  // Points ranking, small, bottom-right; players who left are greyed.
  const lh = f * 1.2;
  const [k, more] = shown(ranking.length, Math.floor((CH * 0.5) / lh) - 1);
  const ph = (k + (more ? 2 : 1)) * lh + f / 2;
  const x0 = W - pw - u * 0.3;
  const y0 = CH - u * 0.3 - ph;
  rect(x0, y0, pw, ph, '#000b');
  text('Points', x0 + f / 2, y0 + lh * 0.7, f, 'left', '#fff8');
  for (let i = 0; i < k; i++) {
    const r = ranking[i];
    const y = y0 + lh * (i + 1.7);
    c.globalAlpha = r.left ? 0.4 : 1;
    text(`${i + 1}. ${r.name}`, x0 + f / 2, y, f, 'left', r.color, pw - f * 3.2);
    text(r.points + '', x0 + pw - f / 2, y, f, 'right');
  }
  c.globalAlpha = 1;
  if (more) {
    text(`+${more} more`, x0 + f / 2, y0 + lh * (k + 1.7), f, 'left', '#fff8');
  }
};
