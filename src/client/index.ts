import { obstacles } from '../shared/arena';
import {
  GHOST,
  INTERP_DELAY,
  PUCK_R,
  RESPAWN,
  STUN,
  TICK_HZ,
  W,
  paddleR,
} from '../shared/constants';
import { clampPaddle, solid } from '../shared/physics';
import { decodeSnapshot, encodeInput, parseText } from '../shared/protocol';
import type { ServerText } from '../shared/protocol';
import type { PlayerInfo, SocketLike, Team } from '../shared/types';
import { gain, oneEuro, reach, step } from './aim';
import { latency, predict, rebase, reset, view } from './predict';
import { logoImage } from './logo';
import { sound } from './sound';
import { countdown, hud, pen, stadium, text, veil, surface, welcome } from './render';
import { scene } from './three';
import type { Obstacle3D, Spell3D, Thing3D, View3D } from './three';
import { CH, frameOf, podium, sample } from './util';
import type { Stamped } from './util';

export type { Phase, PlayerInfo, Rank, SocketLike, Team } from '../shared/types';
export { logo } from './logo';

/** Ticks a genie's bolt takes to fade out at the end of its spell. */
const ZAP = 72;

/** A puck let up by a vortex: its splash lasts RISE ms, the puck pops up in the first 60 %. */
const RISE = 700;

/** A round trip is measured every PING ms. */
const PING = 2000;
/** The buttons' row at the top, CSS px: the round line beside them, the table below. */
const NAV = 52;
/** Inputs go out on the pointer event, at most one per SEND ms; the rest on the next frame. */
const SEND = 8;
/**
 * The browser's guess of where the pointer is by the next frame holds this long (ms), a frame and
 * a half: past it, a pointer at rest is no longer led.
 */
const LEAD = 25;
/** Where the locked pointer's sensitivity is remembered. */
const SENS = 'air-hockey:sensitivity';

/** Payload of the 'match' event: the host's match message, without its type tag. */
export type MatchState = Omit<Extract<ServerText, { t: 'match' }>, 't'>;

export interface AirHockeyOptions {
  /** Player name shown on screen. */
  name: string;
  /** WebSocket URL, room in the path: wss://host/<room>. Ignored when socket is given. */
  url?: string;
  /** Any WebSocket-like socket, e.g. localSocket('room') from 'air-hockey/local'. */
  socket?: SocketLike;
  /** Full screen button in the top right corner, where the browser allows it. Default true. */
  fullscreen?: boolean;
  /**
   * Fill the container, which sets the room (its width and height): the canvas takes all of it,
   * the table its full width. Default false: the full width, the height following a 5:3 aspect.
   */
  fill?: boolean;
  /** Sound effects, and their mute button next to the full screen one. Default true. */
  sound?: boolean;
  /**
   * A click on the table locks a mouse or trackpad pointer while playing: the mallet follows its
   * moves, - and + set how far. Escape frees it. Default true.
   */
  lock?: boolean;
}

export type AirHockeyEvent = 'roster' | 'score' | 'goal' | 'match' | 'open' | 'close';

export interface AirHockey {
  on(event: AirHockeyEvent, cb: (payload: unknown) => void): () => void;
  destroy(): void;
}

type Listener = [AirHockeyEvent, (payload: unknown) => void];

/** Mounts the game in container (Shadow DOM + canvas) and joins. */
export const airHockey = (container: HTMLElement, opts: AirHockeyOptions): AirHockey => {
  const wrap = document.createElement('div');
  const root = wrap.attachShadow({ mode: 'open' });
  // Any aspect: the table spans the canvas width, the score and the rosters go in the top corners.
  // Without fill the canvas is 5:3, a phone on its side (a landscape screen at most 500 px high)
  // 2.6:1; with fill, and in full screen, it takes the whole box.
  root.innerHTML =
    `<style>div{position:relative}canvas{display:block;width:100%;aspect-ratio:${W}/${CH};touch-action:none;border-radius:16px}` +
    `nav{position:absolute;right:6px;top:6px;height:${NAV - 12}px;display:flex;flex-direction:row-reverse;gap:6px}` +
    `button{height:100%;aspect-ratio:1;padding:0;border:0;border-radius:8px;background:#fff2;color:#fff;cursor:pointer}` +
    `button:hover{background:#fff4}button:focus-visible{outline:2px solid #fff}svg{width:70%;height:70%}` +
    `@media (orientation:landscape) and (max-height:500px){canvas{aspect-ratio:2.6}}` +
    `:host(:fullscreen){background:#08131d}:host(:fullscreen) canvas{border-radius:0}` +
    // A phone held upright: the landscape rink would be a strip, the paddles too small to steer.
    `p{display:none;position:absolute;inset:0;margin:0;place-content:center;border-radius:16px;background:#08131de6;color:#fff;font:600 18px system-ui,sans-serif}` +
    `@media (orientation:portrait) and (pointer:coarse) and (max-width:600px){p{display:grid}}` +
    (opts.fill ? ':host{display:block;height:100%}' : '') +
    `:host(:fullscreen) div,div.fill{height:100%}:host(:fullscreen) canvas,.fill canvas{height:100%;aspect-ratio:auto}` +
    `</style>` +
    `<div><canvas></canvas><nav><button type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path/></svg></button>` +
    `<button type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z"/><path/></svg></button></nav><p>Turn your phone sideways</p></div>`;
  container.append(wrap);
  const canvas = root.querySelector('canvas')!;
  const c = canvas.getContext('2d');
  const [button, mute] = root.querySelectorAll('button');
  const path = root.querySelector('path')!;
  const wave = mute.querySelectorAll('path')[1];

  /** The 3D view, on a canvas under the flat one (which keeps the HUD); null without WebGL2. */
  const glc = document.createElement('canvas');
  glc.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;aspect-ratio:auto';
  canvas.style.position = 'relative';
  canvas.before(glc);
  const g3 = scene(glc, arena => surface(arena, 2048));
  // The table below the round line and the buttons.
  const place3d = () => g3?.resize(canvas.width, canvas.height, NAV / (canvas.clientHeight || 1));

  const listeners = new Set<Listener>();
  const emit = (event: AirHockeyEvent, payload?: unknown) =>
    listeners.forEach(([e, cb]) => (e == event ? cb(payload) : 0));

  const buf: Stamped[] = [];
  /** The canvas in field units, the rink centred on it. */
  let L = frameOf(W / CH);
  let players = new Map<number, PlayerInfo>();
  let you = -1;
  /** Pointer, clamped to the own half: the own paddle's target, filtered (see track). */
  let me: [number, number] | undefined;
  /** The same, as the pointer gives it. */
  let aim: [number, number] | undefined;
  let smooth = oneEuro();
  /** A locked pointer's sensitivity; when it last changed or the pointer got locked (ms). */
  let sens = +(localStorage.getItem(SENS) ?? 1) || 1;
  let told = -1e4;
  /**
   * Moves come with pointerrawupdate: the pointermove after each would count a locked one twice.
   * Unlocked, it brings only its lead, so its point does not take the target a frame ahead and
   * the next raw move back.
   */
  let raw = false;
  /** The unlocked pointer, client px; its lead to where the browser expects it next, and since when (ms). */
  let pt: [number, number] | undefined;
  let lead: [number, number] = [0, 0];
  let led = -1e4;
  /** Local simulation of the puck and the own paddle. */
  const P = predict();
  let dirty = false;
  let open = false;
  /** When the last input and the last ping went out (ms). */
  let sent = 0;
  let pinged = -PING;
  let score = '';
  let goalAt = -1e4;
  /** The last goal: who scored it (or put it in their own net), and whether it went against us. */
  let goalBy: PlayerInfo | undefined;
  let own = false;
  let against = false;
  /** The last toucher's colour, for the puck; rings where it hit: [x, y, when (ms), colour]. */
  let tint = '';
  let rings: [number, number, number, string][] = [];
  /** The other mallet last seen on the puck: their hits are not predicted, contact tells them. */
  let near = -1;
  /** The table shakes for a moment on a goal or a hard hit: since when (ms), how hard (0 → 1). */
  let shook = -1e4;
  let shake = 0;
  const still = !!self.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const buzz = (ms: number | number[]) => navigator.vibrate?.(ms);
  /** Countdown: when play starts (ms), from the 'ready' message; when it did, from 'play'. */
  let goAt = 0;
  let playAt = -1e4;
  /** What goes over the rink instead of the game: a lost connection, a full room, no WebGL2. */
  let msg = g3 ? '' : 'Your browser cannot show the game (WebGL2 is off)';
  let raf = 0;
  let dead = false;
  let match: MatchState | undefined;
  /** Per obstacle: Snapshot.obs since drawn last frame, and when it came back in play (ms). */
  const was: number[] = [];
  const back: number[] = [];
  /** The vortex holding the puck last frame (-1: none), and when and where it let it up (ms). */
  let sunk = -1;
  let rose = -1e4;
  let spot = [0, 0];

  const ws = opts.socket ?? (new WebSocket(opts.url!) as unknown as SocketLike);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    open = true;
    ws.send(JSON.stringify({ t: 'join', name: opts.name }));
    emit('open');
  };
  ws.onclose = () => {
    open = false;
    msg ||= 'Connection closed';
    emit('close');
  };
  ws.onmessage = ({ data }) => {
    if (typeof data != 'string') {
      const s = decodeSnapshot(data);
      if (s) {
        const now = performance.now();
        buf.push({ t: now, s });
        rebase(P, s, you, now);
        if (buf.length > 8) {
          buf.shift();
        }
        if (score != (score = s.score + '')) {
          emit('score', s.score);
        }
      }
      return;
    }
    const m = parseText<ServerText>(data);
    if (m?.t == 'roster') {
      you = m.you;
      if (players.size) {
        const d = m.players.length - players.size;
        sfx.play(d > 0 ? 'join' : d < 0 ? 'leave' : '');
      }
      players = new Map(m.players.map(p => [p.id, p]));
      emit('roster', { you, players: m.players });
    } else if (m?.t == 'goal') {
      goalAt = shook = performance.now();
      shake = 1;
      against = players.get(you)?.team == 1 - m.team;
      goalBy = players.get(m.by ?? -1);
      own = goalBy?.team == 1 - m.team;
      tint = '';
      buzz(against ? 120 : [60, 50, 160]);
      sfx.play(against ? 'conceded' : 'goal');
      // The crowd: louder on the goal that wins the table.
      sfx.play(against ? 'groan' : 'cheer', m.score[m.team] >= (match?.goals ?? 1e9) ? 1 : 0.6);
      emit('goal', { team: m.team, score: m.score });
    } else if (m?.t == 'match') {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { t, ...rest } = m;
      const now = performance.now();
      // 'ready' says how long is left as of sending: a joiner mid-countdown counts from there too.
      if (m.phase == 'ready') {
        goAt = now + (m.left ?? 0);
      }
      // The countdown ends where the paddles got to: the pointer stays the target.
      const go = m.phase == 'play' && match?.phase == 'ready';
      if (go) {
        playAt = now;
      } else {
        // The host puts paddles back on their spawn points at round start: drop the prediction
        // until the pointer moves again, or our paddle would be drawn where it no longer is.
        me = aim = pt = undefined;
        smooth = oneEuro();
      }
      reset(P, m.phase, m.arena, m.size, m.count, m.seed);
      sfx.scene(m.arena);
      const lost = (w?: number) => players.get(you)?.team == 1 - (w ?? 0);
      const was = match?.phase;
      if (m.phase == 'break' && was == 'play' && m.winner == null && m.won != null) {
        // The own table is over, others still play: its result, then the wait.
        sfx.play(lost(m.won) ? 'untable' : 'table');
      } else if (
        (m.phase == 'break' || m.phase == 'end') &&
        (was == 'play' || (was == 'break' && match?.winner == null && m.winner != null))
      ) {
        // The round's result (the match's at the end), straight from play or after the wait.
        sfx.play(lost(m.winner) ? 'lose' : 'win');
      }
      if (m.phase == 'end' && was != 'end') {
        sfx.play('podium');
      }
      emit('match', (match = rest));
    } else if (m?.t == 'boards' && match) {
      emit('match', (match = { ...match, boards: m.boards }));
    } else if (m?.t == 'pong') {
      latency(P, performance.now() - m.n);
    } else if (m?.t == 'full') {
      msg = 'Room is full';
    }
  };

  const ac = new AbortController();
  const sfx = sound(root, ac.signal, opts.sound != false);
  const syncMute = () => {
    mute.setAttribute('aria-label', sfx.muted ? 'Sound on' : 'Sound off');
    wave.setAttribute('d', sfx.muted ? 'M16 9l5 6m0-6l-5 6' : 'M16 9a4 4 0 010 6m3-9a8 8 0 010 12');
  };
  syncMute();
  mute.hidden = opts.sound == false;
  mute.addEventListener('click', () => ((sfx.muted = !sfx.muted), syncMute()), ac);
  /** Sound state: countdown second last beeped, obstacles under a spell. */
  let beeped = 0;
  let badge: HTMLImageElement | undefined;
  let whooshed = false;
  const casting: boolean[] = [];
  const locked = () => root.pointerLockElement == canvas;
  const onPointer = (e: PointerEvent) => {
    const team = players.get(you)?.team;
    if (team == null || !g3) {
      return;
    }
    const z = P.w.size;
    raw ||= e.type == 'pointerrawupdate';
    const again = raw && e.type == 'pointermove';
    if (locked()) {
      const from = aim ?? (P.me && [P.me.x, P.me.y]);
      if (from && !again) {
        const k = gain(g3, team, z, canvas.clientHeight) * sens;
        const [dx, dy] = step(team, e.movementX, e.movementY, k);
        aim = clampPaddle(team, from[0] + dx, from[1] + dy, z, paddleR(P.w.count));
      }
    } else {
      // Where the browser expects the pointer to be by the next frame, where it can tell: the
      // mallet is drawn a frame or two after the event, it then stands under the pointer. Kept as
      // a lead over the point, for the raw moves until the next guess.
      const q = e.getPredictedEvents?.().at(-1);
      if (q) {
        lead = [q.clientX - e.clientX, q.clientY - e.clientY];
        led = performance.now();
      }
      if (!again) {
        pt = [e.clientX, e.clientY];
      }
      point(performance.now());
    }
    if (
      e.type == 'pointerdown' &&
      e.pointerType == 'mouse' &&
      opts.lock != false &&
      !locked() &&
      (match?.phase == 'play' || match?.phase == 'ready')
    ) {
      // A promise in some browsers, which refuse it after Escape for a moment: never mind.
      (canvas.requestPointerLock() as unknown as Promise<void> | undefined)?.catch?.(() => {});
    }
    track(performance.now());
    // At once, not on the next frame: up to 16 ms sooner on the host.
    if (performance.now() - sent >= SEND) {
      input();
    }
  };
  /** The unlocked pointer, led while its lead holds, to the own target. */
  const point = (now: number) => {
    const team = players.get(you)?.team;
    if (!pt || team == null || !g3 || locked()) {
      return;
    }
    const k = now - led < LEAD ? 1 : 0;
    const [x, y] = [pt[0] + k * lead[0], pt[1] + k * lead[1]];
    const r = canvas.getBoundingClientRect();
    const z = P.w.size;
    aim = clampPaddle(
      team,
      ...reach(g3, team, z, (x - r.left) / r.width, (y - r.top) / r.height),
      z,
      paddleR(P.w.count),
    );
  };
  /** The own target, filtered from the pointer: on each move and each frame, still or not. */
  const track = (now: number) => {
    if (aim) {
      const [x, y] = smooth(...aim, now);
      const n: [number, number] = Math.hypot(x - aim[0], y - aim[1]) < 1 ? aim : [x, y];
      if (n[0] != me?.[0] || n[1] != me[1]) {
        me = n;
        dirty = true;
      }
      // At once, not on the next frame: a snapshot in between steps the own mallet up to now, with
      // the old target it stood still for that frame, then jumped.
      if (P.me) {
        [P.me.tx, P.me.ty] = n;
      }
    }
  };
  const input = () => {
    if (dirty && open && me) {
      ws.send(encodeInput(...me));
      sent = performance.now();
      dirty = false;
    }
  };
  // The raw moves too, where the browser has them (Chromium, secure pages): they come as the
  // pointer moves, not held for the next frame. The usual move after it changes nothing more.
  canvas.addEventListener('pointerrawupdate', onPointer as EventListener, ac);
  canvas.addEventListener('pointermove', onPointer, ac);
  canvas.addEventListener('pointerdown', onPointer, ac);
  document.addEventListener(
    'pointerlockchange',
    () => (told = locked() ? performance.now() : told),
    ac,
  );
  document.addEventListener(
    'keydown',
    e => {
      const d = { '-': 1 / 1.2, '+': 1.2, '=': 1.2 }[e.key];
      if (d && locked()) {
        sens = Math.min(3, Math.max(0.3, sens * d));
        localStorage.setItem(SENS, sens.toFixed(2));
        told = performance.now();
      }
    },
    ac,
  );

  // Full screen on the wrapper: Escape or the button again leaves it.
  const full = () => document.fullscreenElement == wrap;
  const syncFull = () => {
    button.setAttribute('aria-label', full() ? 'Exit full screen' : 'Full screen');
    path.setAttribute(
      'd',
      full() ? 'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5' : 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
    );
  };
  syncFull();
  button.hidden = opts.fullscreen == false || !document.fullscreenEnabled;
  // In full screen a phone turns landscape where it can (Android); leaving unlocks it.
  const turn = () =>
    (screen.orientation as { lock?: (o: string) => Promise<void> } | undefined)?.lock?.(
      'landscape',
    );
  button.addEventListener(
    'click',
    () =>
      (full() ? document.exitFullscreen() : wrap.requestFullscreen().then(turn)).catch(() => {}),
    ac,
  );
  document.addEventListener('fullscreenchange', syncFull, ac);

  if (opts.fill) {
    root.querySelector('div')!.className = 'fill';
  }
  const ro = new ResizeObserver(() => {
    L = frameOf(canvas.clientHeight ? canvas.clientWidth / canvas.clientHeight : W / CH);
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = (canvas.width * L.h) / L.w;
    place3d();
  });
  ro.observe(canvas);

  /**
   * Sets a style only when it changes: a write each frame, even of the same value, left the style
   * to recompute in every pointer event's getBoundingClientRect, up to 1000 times a second.
   */
  const restyle = (el: HTMLElement, key: 'cursor' | 'translate', v: string) => {
    if (el.style[key] != v) {
      el.style[key] = v;
    }
  };

  const draw = (c: CanvasRenderingContext2D, now: number) => {
    const k = canvas.width / L.w;
    const [x0, y0] = [k * L.x, k * L.y];
    // Font size in field units, never under 12 CSS px.
    const f = Math.max(35, (12 * devicePixelRatio) / k);
    // Rink size factor of the round, obstacles in play and their seed: the defaults before any
    // match message.
    const { size = 1, count = 7, seed = 0 } = match ?? {};
    const arena = match?.arena ?? 'ice';
    pen(c, f, size);
    c.setTransform(k, 0, 0, k, 0, 0);
    c.textBaseline = 'middle';
    // The 3D view lies under this canvas: only the HUD, names and round messages go on it.
    c.clearRect(0, 0, L.w, L.h);
    // While playing the own mallet is the pointer: the system cursor, drawn frames ahead of the
    // game, would only show how far behind it the mallet is.
    const playing =
      players.get(you)?.team != null && (match?.phase == 'play' || match?.phase == 'ready');
    restyle(canvas, 'cursor', playing && g3 ? 'none' : '');
    if (!playing && locked()) {
      document.exitPointerLock();
    }
    const obs3: Obstacle3D[] = [];
    const pads3: Thing3D[] = [];
    const spells: Spell3D[] = [];
    /** Over the mallets: [text, x, y, colour], world units. */
    const tags: [string, number, number, string][] = [];
    let puck3: View3D['puck'];
    let splash3: View3D['splash'];
    let aim3: View3D['aim'];
    let pr = PUCK_R;

    const s = view(P, sample(buf, now - INTERP_DELAY), now, me);
    // Time of the puck's last contact with each obstacle; absent before prediction tracks it.
    const hits = P.hits;
    const tick = s?.tick ?? 0;
    // Times each one was removed: an iceberg comes back elsewhere, its ghost shows where.
    const ts = s?.obs?.map(o => o.times) ?? [];
    // A genie's spell, ticks since it struck (-1: none): it stands still, behind the tick by its lag.
    const spell = (i: number) => s?.obs?.[i]?.cast ?? -1;
    const all = obstacles(
      arena,
      tick,
      size,
      count,
      seed,
      ts,
      s?.obs?.map((o, i) => (o.lag ?? 0) + Math.max(0, spell(i))) ?? [],
    );
    all.forEach((o, i) => {
      // Absent: intact and in play. Removed: drawn from where it was then (one removal less),
      // ghost where it is now.
      const st = s?.obs?.[i];
      const since = st?.since ?? -1;
      if (since < 0 && was[i] >= 0) {
        back[i] = now;
      }
      if (since >= 0 && was[i] == -1) {
        sfx.play('crash');
      }
      was[i] = since;
      const then =
        since >= 0 && since < RESPAWN - GHOST
          ? obstacles(
              arena,
              tick - since,
              size,
              count,
              seed,
              ts.map((t = 0, j) => t - +(j == i)),
            )[i]
          : o;
      obs3.push({
        o,
        from: then,
        ms: since >= 0 ? (since * 1000) / TICK_HZ : -1,
        back: now - (back[i] ?? -1e9),
        age: now - (hits?.[i] ?? -1e9),
        hits: st?.hits ?? 0,
        angle: st?.angle ?? 0,
      });
    });
    // The local puck's contacts: paddles, obstacles (each kind its own), boards.
    for (const [kind, id] of P.fx.splice(0)) {
      // A ring where it hit, in the hitter's colour (white off a board); the puck takes that colour.
      const k = s?.puck;
      if (k && (kind == 'hit' || kind == 'wall')) {
        tint = kind == 'hit' ? (players.get(id)?.color ?? tint) : tint;
        rings.push([k.x, k.y, now, kind == 'hit' ? tint : '#fff']);
        // A hard shot shakes the table a little; your own hit buzzes on a phone.
        if (kind == 'hit' && Math.hypot(k.vx, k.vy) > 1700 * size) {
          shook = now;
          shake = 0.35;
        }
        if (kind == 'hit' && id == you) {
          buzz(12);
        }
      }
      sfx.play(
        kind == 'hit'
          ? id == you
            ? 'hit'
            : 'tap'
          : kind == 'wall'
            ? 'wall'
            : (all[id]?.kind ?? ''),
      );
    }
    if (s) {
      const { x, y, vx, vy } = s.puck;
      // At sea, what holds it takes it under: a vortex down its funnel, a shark into its belly.
      // Smaller as it nears the centre, out of sight there.
      const h = arena == 'sea' ? all[s.held ?? -1] : undefined;
      pr *= h ? Math.min(1, Math.hypot(x - h.x, y - h.y) / h.r) : 1;
      // Let up by a vortex: a splash where it surfaces, the puck popping up a little past its size.
      if (sunk >= 0 && !h) {
        rose = now;
        spot = [x, y];
        sfx.play('splash');
      }
      sunk = h?.kind == 'vortex' ? s.held! : -1;
      const q = (now - rose) / RISE;
      if (q < 1) {
        const t = Math.min(1, q * 1.6) - 1;
        pr *= Math.max(0, 1 + 2.7 * t ** 3 + 1.7 * t ** 2);
        splash3 = { x: spot[0], y: spot[1], q };
      }
      // Past most of the top speed, a whoosh, once per burst.
      const fast = Math.hypot(vx, vy) > 1700 * size;
      if (fast && !whooshed) {
        sfx.play('whoosh');
      }
      whooshed = fast;
      // Top speeds scale with the rink: so does the speed that leaves a trail.
      puck3 = { x, y, r: pr, fast: Math.hypot(vx, vy) > 1000 * size };
      // The extra defenders in a crease are ghosts the puck goes through: see-through.
      const firm = solid(
        s.paddles.map(p => ({
          ...p,
          team: (players.get(p.id)?.team ?? +(p.x > (W * size) / 2)) as Team,
        })),
        size,
      ).map(p => p.id);
      // Another mallet on the puck: its colour, a ring (ours come from the prediction).
      const on = s.paddles.find(
        p => p.id != you && Math.hypot(p.x - x, p.y - y) < (paddleR(P.w.count) + PUCK_R) * 1.15,
      );
      if (on && on.id != near) {
        tint = players.get(on.id)?.color ?? tint;
        rings.push([x, y, now, tint]);
      }
      near = on?.id ?? -1;
      for (const p of s.paddles) {
        const info = players.get(p.id);
        pads3.push({
          x: p.x,
          y: p.y,
          r: paddleR(P.w.count),
          color: info?.color ?? '#888',
          alpha: firm.includes(p.id) ? 1 : 0.35,
        });
        // The own mallet is the one in front of the player: no name over it. Where it lags
        // behind the pointer, a ring shows where it is going.
        if (p.id != you) {
          tags.push([info?.name ?? '', p.x, p.y, '#163049']);
        } else if (me && Math.hypot(me[0] - p.x, me[1] - p.y) > 60) {
          aim3 = [...me, info?.color ?? '#fff'];
        }
      }
      // Genie spells: the victim paralysed, its seconds left over it, a bolt from the genie all
      // along (fading out over the last ZAP ticks).
      all.forEach((o, i) => {
        const t = spell(i);
        const v = s.paddles.find(p => p.id == s.obs?.[i]?.victim);
        if (t >= 0 && v && !casting[i]) {
          sfx.play('zap', v.id == you ? 1 : 0.5);
        }
        casting[i] = t >= 0;
        if (t >= 0 && v) {
          const fade = Math.max(0, 1 - (STUN - t) / ZAP);
          spells.push({ gx: o.x, gy: o.y, vx: v.x, vy: v.y, left: 1 - t / STUN, fade });
          tags.push([Math.ceil((STUN - t) / TICK_HZ) + '', v.x, v.y, '#b8860b']);
        }
      });
    }
    const ended = match?.phase == 'end' && !msg && open;
    if (g3 && !ended) {
      g3.side(players.get(you)?.team ?? 0);
      // prettier-ignore
      rings = rings.filter(r => now - r[2] < 450);
      const lit = 1 - (now - goalAt) / 900;
      g3.draw({
        arena,
        size,
        now,
        puck: puck3,
        paddles: pads3,
        obs: obs3,
        spells,
        splash: splash3,
        tint,
        rings: rings.map(([x, y, t, c]) => [x, y, (now - t) / 450, c]),
        lit: lit > 0 ? [lit * 0.8, against ? '#f43' : '#fc3'] : undefined,
        aim: aim3,
      });
      // The shake, on the 3D view only: the scores and names stay put.
      const q = still ? 0 : (1 - (now - shook) / 350) * shake;
      restyle(
        glc,
        'translate',
        q > 0 ? `${Math.sin(now / 13) * q * 7}px ${Math.cos(now / 17) * q * 5}px` : '',
      );
      // Names (and spell countdowns) over the mallets, where they stand on screen.
      c.lineWidth = f / 5;
      c.lineJoin = 'round';
      c.strokeStyle = '#fffc';
      for (const [label, x, y, color] of tags) {
        const [fx, fy] = g3.project(x, y, (paddleR(P.w.count) / size) * 1.5, size);
        c.font = `bold ${f}px sans-serif`;
        c.textAlign = 'center';
        c.strokeText(label, fx * L.w, fy * L.h - f * 0.7);
        text(label, fx * L.w, fy * L.h - f * 0.7, f, 'center', color);
      }
    }
    // Back to base rink coordinates: veils cover the rink area whatever its size.
    c.setTransform(k, 0, 0, k, x0, y0);
    const { phase, winner, ranking = [] } = match ?? {};
    // Countdown over the rink: 3, 2, 1, one second each, then PLAY! for 600 ms.
    if (phase == 'ready') {
      const t = (goAt - now) / 1000;
      const n = Math.max(1, Math.ceil(t));
      countdown(n + '', Math.min(1, n - t));
      if (n != beeped && t <= 3) {
        sfx.play('beep');
      }
      beeped = n;
    } else if (phase == 'play' && now - playAt < 600) {
      if (beeped) {
        sfx.play('go');
      }
      beeped = 0;
      countdown('PLAY!', (now - playAt) / 600, '#fc3');
    }
    const label = msg || (open ? '' : 'Connecting…');
    const a = 1 - (now - goalAt) / 600;
    if (a > 0 && phase != 'break' && phase != 'end') {
      veil(`rgba(255,204,51,${a / 2})`, own ? 'OWN GOAL!' : 'GOAL!', goalBy?.name, goalBy?.color);
    }
    // The waiting screen says it all on the rink: the bands keep the rosters only.
    const waiting = !phase || phase == 'wait';
    if (waiting) {
      // Before the match: the logo, what it waits for, the sides.
      const n = [0, 1].map(t => [...players.values()].filter(p => p.team == t).length);
      welcome(
        (badge ??= logoImage()),
        label || 'Waiting for a player on each side',
        players.size ? `Left ${n[0]} · Right ${n[1]}` : '',
        now,
      );
    } else if (label || phase == 'break') {
      veil('#000a');
    }
    c.setTransform(k, 0, 0, k, 0, 0);
    // Past one table, the bands show the receiver's.
    hud(
      [...players.values()].filter(p => p.table == match?.table),
      you,
      s ? s.score.join(' : ') : '',
      waiting ? '' : label,
      match ?? {},
      L.h,
      (NAV * devicePixelRatio) / k,
    );
    // Under the table: how to steer finer, then how to get out of it.
    const tip = locked()
      ? now - told < 2500 && `Esc frees the pointer · - + sensitivity ×${sens.toFixed(1)}`
      : phase == 'ready' && opts.lock != false && self.matchMedia?.('(pointer:fine)').matches
        ? 'Click the table to steer by the moves of your mouse or trackpad'
        : '';
    if (tip) {
      text(tip, L.w / 2, L.h - f, f * 0.9, 'center', '#fffd');
    }
    if (ended && g3) {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, canvas.width, canvas.height);
      const at = g3.podium({
        now,
        top: podium(ranking).map(({ id, color }) => ({ id, color })),
        crowd: ranking.map(r => r.color),
      });
      // W × CH, as large as the canvas holds, centred.
      const z = Math.min(canvas.height / CH, canvas.width / W);
      const [x, y] = [(canvas.width - z * W) / 2, (canvas.height - z * CH) / 2];
      c.setTransform(z, 0, 0, z, x, y);
      stadium(
        ranking,
        winner,
        (...p) => {
          const [fx, fy] = at(...p);
          return [(fx * canvas.width - x) / z, (fy * canvas.height - y) / z];
        },
        y / z,
      );
    }
  };

  const frame = () => {
    raf = requestAnimationFrame(frame);
    const now = performance.now();
    // A lead run out with no move since: the target back under the pointer.
    if ((lead[0] || lead[1]) && now - led >= LEAD) {
      lead = [0, 0];
      point(now);
    }
    track(now);
    input();
    if (open && now - pinged >= PING) {
      ws.send(JSON.stringify({ t: 'ping', n: (pinged = now) }));
    }
    if (c && canvas.width) {
      draw(c, now);
    }
  };
  raf = requestAnimationFrame(frame);

  return {
    on(event, cb) {
      const l: Listener = [event, cb];
      listeners.add(l);
      return () => listeners.delete(l);
    },
    destroy() {
      if (dead) {
        return;
      }
      dead = true;
      cancelAnimationFrame(raf);
      ac.abort();
      ro.disconnect();
      listeners.clear();
      ws.onopen = ws.onclose = ws.onmessage = null;
      ws.close();
      wrap.remove();
    },
  };
};
