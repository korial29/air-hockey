// Canvas drawing in field units, over the 3D view (three.ts): the HUD bands, the round messages
// and the end-of-match stadium; and each scene's rink surface, painted once for the 3D table.
import { CREASE, GOAL, H, W } from '../shared/constants';
import type { PlayerInfo, Rank, Team } from '../shared/types';
import type { MatchState } from './index';
import { STEPS } from './three';
import { CH, byTeam, podium, rnd, shown } from './util';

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
  // A soft shadow: the text stays readable over the scenery round the table.
  c.shadowColor = '#000a';
  c.shadowBlur = size / 4;
  c.fillText(s, x, y, max);
  c.shadowBlur = 0;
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

/** Covers the canvas (in rink coordinates, the rink centred on it) with color, label in the middle. */
export const veil = (color: string, label = '', sub = '', subColor = '#fff') => {
  rect(0, -H, W, H * 3, color);
  text(label, W / 2 + 5, H / 2 + 5, f * 2, 'center', '#0006');
  text(label, W / 2, H / 2, f * 2);
  // Under it, who: the scorer's name in their colour.
  text(sub, W / 2 + 4, H / 2 + f * 2 + 4, f * 1.3, 'center', '#0008');
  text(sub, W / 2, H / 2 + f * 2, f * 1.3, 'center', subColor);
};

/**
 * The waiting screen over the rink, in rink coordinates: the logo (once loaded), bobbing a little,
 * then what the match waits for and how many stand on each side.
 */
export const welcome = (logo: HTMLImageElement, say: string, teams: string, now: number) => {
  rect(0, -H, W, H * 3, '#08131dcc');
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

/** A team's column, in a top corner of the canvas: beside the far end of the table, never over it. */
const COL = 440;

/**
 * Each team in its top corner, under the buttons (from top): its score, a dot per round (lit for
 * each one won), its roster, down to half the canvas height. The round line between them, the
 * messages over the rink on a dark pill that reads on the ice as on the sand. Canvas units: W
 * wide, h high.
 */
export const hud = (
  players: PlayerInfo[],
  you: number,
  score: string,
  label: string,
  m: Partial<MatchState>,
  h: number,
  top: number,
) => {
  const { phase, round = 0, rounds = 0, goals, wins = [0, 0] } = m;
  const lh = f * 1.1;
  // Rows for names under the dots, down to half the height.
  const rows = Math.max(1, Math.floor((h / 2 - top - f * 5.6) / lh));
  byTeam(players).forEach((team, t) => {
    const x0 = t ? W - COL : 0;
    const cx = x0 + COL / 2;
    text(side(t as Team), cx, top + f, f, 'center', '#fff8');
    text(score.split(' : ')[t] ?? '', cx, top + f * 3, Math.max(f * 2.5, 90), 'center');
    for (let i = 0; i < rounds; i++) {
      circle(cx + (i - (rounds - 1) / 2) * f, top + f * 4.8, f / 3, i < wins[t] ? '#fc3' : '#fff3');
    }
    team.forEach((p, i) => {
      const y = top + f * 6.2 + i * lh;
      if (i < rows - 1 || team.length == rows) {
        circle(x0 + f * 1.2, y, f / 3, p.color);
        text(p.name, x0 + f * 1.8, y, f, 'left', p.id == you ? '#fc3' : '#fff', COL - f * 2.4);
      } else if (i == rows - 1) {
        text(`+${team.length - i}`, x0 + f * 1.8, y, f, 'left', '#fff8');
      }
    });
  });
  if (phase == 'play' || phase == 'ready') {
    text(
      `Round ${round}/${rounds} · ${wins.join('–')} · first to ${goals}${at(m)}`,
      W / 2,
      top / 2,
      f,
      'center',
      '#fffb',
      W - 2 * COL,
    );
  }
  const pill = (s: string, y: number, size: number) => {
    const w = Math.min(width(s, size) + size, W - f);
    rect((W - w) / 2, y - size * 0.8, w, size * 1.6, '#08131dcc');
    text(s, W / 2, y, size, 'center', label ? '#fc3' : '#fff', W - f * 2);
  };
  const [say, sub] = label || phase != 'break' ? [label] : result(m);
  if (say) {
    pill(say, h * 0.3, Math.max(f * 1.3, 60));
  }
  if (sub) {
    pill(sub, h * 0.3 + Math.max(f * 2.4, 110), f);
  }
};

/**
 * End of match, over the 3D podium: who won, the names, ranks and goals of the top scorers where
 * they stand (at: a point of the podium → this box), points ranking.
 * room: what the canvas has above and below W × CH.
 */
export const stadium = (
  ranking: Rank[],
  winner: Team | undefined,
  at: (x: number, y: number, z: number) => [number, number],
  room = 0,
) => {
  const u = Math.max(f, 80);
  // On a tall canvas, the title goes up and the points down, clear of the podium.
  const up = Math.min(room, u * 3);
  text(
    `🏆 ${winner == null ? 'Match over' : side(winner) + ' team wins'}`,
    W / 2,
    u * 1.1 - up,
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
    text(r.name, x, u * 2.4 - up, v, 'left', r.color, (ws[i] - v) * z);
    x += ws[i] * z;
  });

  const pw = Math.min(W * 0.36, f * 12);
  const top = podium(ranking);
  STEPS.forEach(([x, h], i) => {
    // On the step's front: its rank, engraved, then the goals.
    const [sx, sy] = at(x, h - 62, 320);
    text(i + 1 + '', sx, sy + u * 0.75, u * 1.15, 'center', '#25324d');
    const r = top[i];
    if (r) {
      const [nx, ny] = at(x, h + (i ? 1060 : 1330), 0);
      text(r.name, nx, ny, f * 1.15, 'center', '#fff', u * 5);
      const goals = `${r.goals} goal${r.goals == 1 ? '' : 's'}`;
      text(goals, sx, sy + u * 1.6, f, 'center', '#25324d', u * 4);
    }
  });

  // Points ranking, small, bottom-right; players who left are greyed.
  const lh = f * 1.2;
  const [k, more] = shown(ranking.length, Math.floor((CH * 0.5) / lh) - 1);
  const ph = (k + (more ? 2 : 1)) * lh + f / 2;
  const x0 = W - pw - u * 0.3;
  const y0 = CH - u * 0.3 - ph + Math.min(room, ph);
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
