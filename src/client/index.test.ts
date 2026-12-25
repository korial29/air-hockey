// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeInput, encodeSnapshot } from '../shared/protocol';
import { obstacles } from '../shared/arena';
import { clampPaddle } from '../shared/physics';
import type { Obstacle, Rank, SocketLike, Team } from '../shared/types';
import { airHockey } from './index';
import type * as Predict from './predict';
import type * as Sound from './sound';
import type { Podium3D, View3D } from './three';
import { CREASE, PADDLE_R, PUCK_R, STUN, W } from '../shared/constants';
import { TOP } from './util';

vi.mock('../shared/physics', async importOriginal => ({
  ...(await importOriginal<object>()),
  clampPaddle: vi.fn((_team: number, x: number, y: number) => [x, y]),
}));

// The ice, sea and desert layouts and the hit times belong to the physics: a fixed fake of each.
const fake = vi.hoisted(() => ({
  hits: [] as number[],
  obs: undefined as
    | {
        hits: number;
        since: number;
        angle: number;
        times?: number;
        cast?: number;
        victim?: number;
      }[]
    | undefined,
}));
/** Every sound the game plays and every scene it sets, in order (the real engine runs too). */
const heard: string[] = [];
vi.mock('./sound', async importOriginal => {
  const real = await importOriginal<typeof Sound>();
  return {
    ...real,
    sound: (...a: Parameters<typeof real.sound>) => {
      const s = real.sound(...a);
      const [play, scene] = [s.play, s.scene];
      s.play = (name, v) => (
        heard.push(v == null || v == 1 ? name : `${name}@${v}`),
        play(name, v)
      );
      s.scene = arena => (heard.push(`scene:${arena}`), scene(arena));
      return s;
    },
  };
});
vi.mock('../shared/arena', () => ({
  obstacles: vi.fn((arena: string): Obstacle[] =>
    arena == 'ice'
      ? [
          { kind: 'iceberg', x: 700, y: 300, r: 70, vx: 0, vy: 0 },
          { kind: 'penguin', x: 1000, y: 500, r: 50, vx: 0, vy: 180 },
        ]
      : arena == 'sea'
        ? [
            { kind: 'vortex', x: 700, y: 300, r: 70, vx: 0, vy: 0 },
            { kind: 'shark', x: 1000, y: 500, r: 50, vx: 120, vy: 180 },
          ]
        : arena == 'desert'
          ? [
              { kind: 'whirlwind', x: 700, y: 300, r: 70, vx: 0, vy: 0 },
              { kind: 'genie', x: 1000, y: 500, r: 50, vx: 0, vy: 180 },
            ]
          : [],
  ),
}));
vi.mock('./predict', async importOriginal => {
  const m = await importOriginal<typeof Predict>();
  return {
    ...m,
    predict: () => Object.assign(m.predict(), { hits: fake.hits }),
    // The obstacle states the rules side will fill, on the drawn snapshot.
    view: (...a: Parameters<typeof m.view>) => {
      const s = m.view(...a);
      return s && fake.obs ? { ...s, obs: fake.obs } : s;
    },
  };
});

/**
 * The 3D view, faked: every view drawn is kept, the pointer maps flat onto the rink (the canvas
 * fraction times the rink), and back. fake.gl false: no WebGL2.
 */
const views = vi.hoisted(() => [] as View3D[]);
const stands = vi.hoisted(() => [] as Podium3D[]);
const gl = vi.hoisted(() => ({ on: true }));
vi.mock('./three', () => ({
  STEPS: [
    [0, 560],
    [-640, 400],
    [640, 330],
  ],
  scene: () =>
    gl.on
      ? {
          draw: (v: View3D) => views.push(v),
          // As a flat rink between the HUD bands of the 4:3 frame (W × 1500, rink 200 down).
          unproject: (fx: number, fy: number, _h: number, size: number) => [
            fx * 2500 * size,
            (fy * 1500 - 200) * size,
          ],
          project: (x: number, y: number, _h: number, size: number) => [
            x / (2500 * size),
            (y / size + 200) / 1500,
          ],
          podium: (v: Podium3D) => {
            stands.push(v);
            return (x: number, y: number) => [0.5 + x / 5000, 0.8 - y / 2500];
          },
          side: () => {},
          resize: () => {},
          destroy: () => {},
        }
      : null,
}));
/** The last podium drawn. */
const stand = () => stands[stands.length - 1];
/** The last view drawn. */
const last = () => views[views.length - 1];

const fakeSocket = () => {
  const sent: (string | ArrayBuffer)[] = [];
  const socket: SocketLike & { sent: typeof sent; closed: boolean } = {
    binaryType: '',
    onopen: null,
    onclose: null,
    onmessage: null,
    sent,
    closed: false,
    send: data => sent.push(data),
    close: () => {
      socket.closed = true;
    },
  };
  return socket;
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  // jsdom has no canvas backend: keep the console quiet and return no context.
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

/**
 * A 2D context that accepts every call and records the text drawn, the canvas y of each
 * text in field units (through setTransform), the fill styles set, and in `at` each text
 * with its canvas y and font size in canvas pixels. Also the stroke styles, the alphas and
 * the translations, the rotations, and in `arcs` each arc's fill style and radius in canvas pixels.
 */
const fakeContext = () => {
  const texts: string[] = [];
  const ys = new Map<string, number>();
  const at: [string, number, number][] = [];
  const styles: string[] = [];
  const strokes: string[] = [];
  const alphas: number[] = [];
  const moves: [number, number][] = [];
  const arcs: [string, number][] = [];
  const turns: number[] = [];
  let m = [1, 0];
  const ctx = new Proxy({ globalAlpha: 1 } as Record<string | symbol, unknown>, {
    get: (t, k) =>
      k in t
        ? t[k]
        : k == 'fillText'
          ? (s: string, _x: number, y: number) => {
              texts.push(s);
              ys.set(s, y + m[1] / m[0]);
              at.push([s, y * m[0] + m[1], parseFloat(String(t.font).split(' ')[1]) * m[0]]);
            }
          : k == 'setTransform'
            ? (a: number, ...r: number[]) => (m = [a, r[4]])
            : k == 'translate'
              ? (x: number, y: number) => moves.push([x, y])
              : k == 'rotate'
                ? (a: number) => turns.push(a)
                : k == 'arc'
                  ? (_x: number, _y: number, r: number) =>
                      arcs.push([String(t.fillStyle), r * m[0]])
                  : k == 'measureText'
                    ? (s: string) => ({ width: s.length * 10 })
                    : String(k).startsWith('create')
                      ? () => ({ addColorStop: () => {} })
                      : () => {},
    set: (t, k, v) => {
      if (k == 'fillStyle') {
        styles.push(v);
      }
      if (k == 'strokeStyle') {
        strokes.push(v);
      }
      if (k == 'globalAlpha') {
        alphas.push(v);
      }
      t[k] = v;
      return true;
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  return Object.assign(texts, { ys, at, styles, strokes, alphas, moves, arcs, turns });
};

const rank = (id: number, team: 0 | 1, goals: number, left?: boolean): Rank => ({
  id,
  name: `p${id}`,
  color: '#f00',
  team,
  points: 50 - id,
  goals,
  hits: id,
  left,
});

afterEach(() => {
  document.body.innerHTML = '';
  views.length = 0;
  gl.on = true;
  vi.restoreAllMocks();
});

describe('airHockey', () => {
  it('mounts in a shadow root, joins, emits events and cleans up', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const socket = fakeSocket();
    const game = airHockey(container, { name: 'Ana', socket });

    const wrap = container.firstElementChild!;
    expect(wrap.shadowRoot!.querySelector<HTMLCanvasElement>('canvas:last-of-type')).not.toBeNull();
    expect(socket.binaryType).toBe('arraybuffer');

    const opened = vi.fn();
    game.on('open', opened);
    socket.onopen!();
    expect(opened).toHaveBeenCalledOnce();
    expect(JSON.parse(socket.sent[0] as string)).toEqual({ t: 'join', name: 'Ana' });

    const roster = vi.fn();
    const off = game.on('roster', roster);
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    expect(roster).toHaveBeenCalledWith({ you: 3, players });
    off();
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    expect(roster).toHaveBeenCalledOnce();

    const goal = vi.fn();
    game.on('goal', goal);
    socket.onmessage!({ data: JSON.stringify({ t: 'goal', team: 1, score: [0, 1] }) });
    expect(goal).toHaveBeenCalledWith({ team: 1, score: [0, 1] });

    const score = vi.fn();
    game.on('score', score);
    const snapshot = (s: [number, number]) =>
      encodeSnapshot({ tick: 1, score: s, puck: { x: 800, y: 450, vx: 0, vy: 0 }, paddles: [] });
    socket.onmessage!({ data: snapshot([0, 1]) });
    socket.onmessage!({ data: snapshot([0, 1]) });
    socket.onmessage!({ data: snapshot([2, 1]) });
    expect(score.mock.calls).toEqual([[[0, 1]], [[2, 1]]]);

    game.destroy();
    game.destroy();
    expect(container.childElementCount).toBe(0);
    expect(socket.closed).toBe(true);
    expect(socket.onmessage).toBeNull();
  });

  it('sends the pointer at once, at most one input per 8 ms, the rest on the next frame', () => {
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const inputs = () => socket.sent.filter(d => typeof d != 'string') as ArrayBuffer[];
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>(
        'canvas:last-of-type',
      )!;
    // 1000 × 600 CSS px for 2500 × 1500 field units: 0.4 px per unit, the rink TOP × 0.4 px down.
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    const move = (x: number) =>
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: 180 }));

    move(100);
    frame(0);
    expect(inputs()).toHaveLength(0); // no team yet: pointer ignored

    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    move(100);
    // Sent on the event, before any frame.
    expect(inputs()).toHaveLength(1);
    expect(decodeInput(inputs()[0])).toEqual({ x: 250, y: 250 });
    now += 4;
    move(200);
    expect(inputs()).toHaveLength(1);
    frame(0);
    frame(0);
    // The newer one on the next frame, once: nothing moved since. Filtered: on its way there.
    expect(inputs()).toHaveLength(2);
    const { x } = decodeInput(inputs()[1])!;
    expect(x).toBeGreaterThan(250);
    expect(x).toBeLessThan(500);
    // The pointer at rest, the target catches up with it, frame by frame, and stops there.
    for (let i = 0; i < 60; i++) {
      now += 16;
      frame(0);
    }
    expect(decodeInput(inputs().at(-1)!)).toEqual({ x: 500, y: 250 });
    const n = inputs().length;
    now += 16;
    frame(0);
    expect(inputs()).toHaveLength(n);
    game.destroy();
  });

  it('aims at the predicted pointer, and hides the cursor while the own mallet is in play', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>(
        'canvas:last-of-type',
      )!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const phase = (p: string) =>
      socket.onmessage!({ data: JSON.stringify({ t: 'match', phase: p, round: 1, wins: [0, 0] }) });
    // Waiting: the cursor shows.
    phase('wait');
    frame(0);
    expect(canvas.style.cursor).toBe('');
    phase('play');
    frame(0);
    expect(canvas.style.cursor).toBe('none');
    // A raw move whose prediction is further on: the input goes to the predicted point.
    const e = new MouseEvent('pointerrawupdate', { clientX: 100, clientY: 180 });
    Object.assign(e, {
      getPredictedEvents: () => [
        { clientX: 150, clientY: 180 },
        { clientX: 200, clientY: 180 },
      ],
    });
    canvas.dispatchEvent(e);
    const sent = socket.sent.filter(d => typeof d != 'string') as ArrayBuffer[];
    expect(decodeInput(sent.at(-1)!)).toEqual({ x: 500, y: 250 });
    // The podium: the cursor is back.
    phase('end');
    frame(0);
    expect(canvas.style.cursor).toBe('');
    game.destroy();
  });

  it('writes the cursor and the shake only when they change: no style to recompute per move', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const root = document.body.firstElementChild!.shadowRoot!;
    const writes: string[] = [];
    for (const el of root.querySelectorAll('canvas')) {
      const style = el.style;
      for (const key of ['cursor', 'translate'] as const) {
        let v = style[key];
        Object.defineProperty(style, key, {
          get: () => v,
          set: (n: string) => ((v = n), writes.push(key)),
        });
      }
    }
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    socket.onmessage!({
      data: JSON.stringify({ t: 'match', phase: 'play', round: 1, wins: [0, 0] }),
    });
    for (let i = 0; i < 5; i++) {
      frame(0);
    }
    expect(writes).toEqual(['cursor']);
    game.destroy();
  });

  it("leads the raw moves by the browser's guess a frame ahead, until the pointer rests", () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>(
        'canvas:last-of-type',
      )!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    socket.onmessage!({
      data: JSON.stringify({ t: 'match', phase: 'play', round: 1, wins: [0, 0] }),
    });
    const sent = () =>
      decodeInput(socket.sent.filter(d => typeof d != 'string').at(-1) as ArrayBuffer)!;
    const raw = (x: number) =>
      canvas.dispatchEvent(new MouseEvent('pointerrawupdate', { clientX: x, clientY: 180 }));
    raw(100);
    expect(sent().x).toBeCloseTo(250, 0);
    // The pointermove after it: its predicted point, 200 px on, is a lead over the raw point.
    const e = new MouseEvent('pointermove', { clientX: 100, clientY: 180 });
    Object.assign(e, { getPredictedEvents: () => [{ clientX: 300, clientY: 180 }] });
    now += 8;
    canvas.dispatchEvent(e);
    for (let i = 0; i < 3; i++) {
      now += 4;
      frame(0);
    }
    const led = sent().x;
    expect(led).toBeGreaterThan(600);
    // The next raw move keeps that lead: no way back to its own point.
    now += 2;
    raw(110);
    now += 2;
    frame(0);
    expect(sent().x).toBeGreaterThanOrEqual(led);
    // At rest, the lead runs out: the target back under the pointer.
    for (let i = 0; i < 60; i++) {
      now += 16;
      frame(0);
    }
    expect(sent().x).toBeCloseTo(275, 0);
    game.destroy();
  });

  it('moves the own mallet on every frame, a snapshot just before it or not', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>(
        'canvas:last-of-type',
      )!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify(m) });
    send({ t: 'roster', you: 3, players: [{ id: 3, name: 'Ana', color: '#f00', team: 0 }] });
    send({ t: 'match', phase: 'play', arena: 'classic', round: 1, wins: [0, 0] });
    const snap = () =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 9,
          score: [0, 0],
          puck: { x: 2000, y: 1000, vx: 0, vy: 0 },
          paddles: [{ id: 3, x: 250, y: 250 }],
        }),
      });
    const mallet = () => last().paddles[0].x;
    snap();
    // A steady hand, 4 px (10 units) each 4 ms; a snapshot 1 ms before every third frame.
    const steps: number[] = [];
    for (let i = 0, x = 100; i < 20; i++) {
      for (let j = 0; j < 4; j++) {
        now += 3;
        if (j == 3 && i % 3 == 0) {
          snap();
        }
        now += 1;
        canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: (x += 4), clientY: 180 }));
      }
      const from = i && mallet();
      frame(0);
      steps.push(mallet() - from);
    }
    // 40 units a frame, the first ones aside (the filter picks up speed): none still, none double.
    expect(Math.min(...steps.slice(5))).toBeGreaterThan(20);
    expect(Math.max(...steps.slice(5))).toBeLessThan(60);
    clock.mockRestore();
    game.destroy();
  });

  it('locks a mouse pointer on a click in play, steers by its moves, frees it off play', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const root = document.body.firstElementChild!.shadowRoot!;
    const canvas = root.querySelector<HTMLCanvasElement>('canvas:last-of-type')!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
    let lockedOn: Element | null = null;
    Object.defineProperty(root, 'pointerLockElement', { get: () => lockedOn });
    canvas.requestPointerLock = vi.fn(() => ((lockedOn = canvas), Promise.resolve())) as never;
    document.exitPointerLock = vi.fn(() => (lockedOn = null));
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const phase = (p: string) =>
      socket.onmessage!({ data: JSON.stringify({ t: 'match', phase: p, round: 1, wins: [0, 0] }) });
    const pointer = (type: string, more: MouseEventInit & { pointerType?: string }) => {
      const e = new MouseEvent(type, { clientX: 100, clientY: 180, ...more });
      Object.defineProperty(e, 'pointerType', { value: more.pointerType });
      canvas.dispatchEvent(e);
    };
    const sent = () =>
      decodeInput(socket.sent.filter(d => typeof d != 'string').at(-1) as ArrayBuffer)!;
    // Waiting: a click locks nothing.
    phase('wait');
    pointer('pointerdown', { pointerType: 'mouse' });
    expect(canvas.requestPointerLock).not.toHaveBeenCalled();
    // In play a touch locks nothing, a mouse click does; the mallet stays where the click put it.
    phase('play');
    pointer('pointerdown', { pointerType: 'touch' });
    expect(canvas.requestPointerLock).not.toHaveBeenCalled();
    pointer('pointerdown', { pointerType: 'mouse' });
    expect(canvas.requestPointerLock).toHaveBeenCalledOnce();
    expect(sent()).toEqual({ x: 250, y: 250 });
    // Locked, the moves steer it: up the screen is ahead (the flat fake: right), at the gain of
    // the own half over the screen height it takes, the clicks' position ignored.
    now += 600;
    pointer('pointermove', { movementX: 10, movementY: -20 });
    const { x, y } = sent();
    expect(x).toBeGreaterThan(250);
    expect(y).toBeGreaterThan(250);
    // Raw moves come first where the browser has them: the move after each is not counted twice.
    now += 600;
    pointer('pointerrawupdate', { movementX: 0, movementY: -20 });
    const after = sent();
    expect(after.x).toBeGreaterThan(x);
    now += 600;
    pointer('pointermove', { movementX: 0, movementY: -20 });
    now += 600;
    frame(0);
    expect(sent()).toEqual(after);
    // The round over: the pointer is free again.
    phase('break');
    frame(0);
    expect(document.exitPointerLock).toHaveBeenCalled();
    game.destroy();
  });

  it('measures the round trip with a ping every 2 s, answered by a pong', () => {
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    let now = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    const pings = () => socket.sent.filter(d => typeof d == 'string' && d.includes('ping'));
    frame(0);
    expect(pings()).toHaveLength(0); // not open yet
    socket.onopen!();
    frame(0);
    expect(pings()).toEqual([JSON.stringify({ t: 'ping', n: 5000 })]);
    now += 1999;
    frame(0);
    expect(pings()).toHaveLength(1);
    now += 1;
    frame(0);
    expect(pings()).toHaveLength(2);
    // Answered: no error, nothing sent back.
    const n = socket.sent.length;
    socket.onmessage!({ data: JSON.stringify({ t: 'pong', n: 5000 }) });
    expect(socket.sent).toHaveLength(n);
    game.destroy();
  });

  it('emits the match message without its tag and draws every phase', () => {
    const texts = fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    const match = vi.fn();
    game.on('match', match);
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify({ t: 'match', ...m }) });
    const draw = () => {
      texts.length = texts.styles.length = 0;
      frame(0);
      return texts;
    };
    const y = (s: string) => texts.ys.get(s)!;
    socket.onopen!();

    // Before the roster, and with no ranking at all.
    send({ phase: 'wait', round: 0, wins: [0, 0] });
    expect(match).toHaveBeenCalledWith({ phase: 'wait', round: 0, wins: [0, 0] });
    expect(draw()).toContain('Waiting for a player on each side');
    send({ phase: 'end', round: 3, wins: [1, 2], winner: 1, ranking: [] });
    expect(draw()).toContain('🏆 Right team wins');

    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    socket.onmessage!({
      data: encodeSnapshot({
        tick: 1,
        score: [4, 2],
        puck: { x: 1, y: 1, vx: 0, vy: 0 },
        paddles: [{ id: 3, x: 400, y: 450 }],
      }),
    });
    send({ phase: 'play', round: 2, rounds: 3, goals: 10, wins: [1, 0] });
    expect(draw()).toEqual(
      expect.arrayContaining(['4', '2', 'Round 2/3 · 1–0 · first to 10', 'Left', 'Right']),
    );
    expect(texts).not.toContain('4 : 2');
    // The round line beside the buttons, each team in its top corner under them, beside the far
    // end of the table (a 300 px canvas: the buttons' row is a big part of it).
    expect(y('Round 2/3 · 1–0 · first to 10')).toBeLessThan(y('Left'));
    expect(y('Left')).toBe(y('Right'));
    // The own mallet carries no name (it is the one in front of the player): the HUD's only.
    expect(texts.filter(t => t == 'Ana')).toHaveLength(1);
    expect(last().paddles).toEqual([expect.objectContaining({ x: 400, y: 450, color: '#f00' })]);
    expect(y('GOAL!')).toBeUndefined();

    const ranking = [rank(1, 0, 2), rank(2, 0, 5), rank(3, 1, 0, true)];
    send({ phase: 'break', round: 2, wins: [2, 0], winner: 0, ranking });
    expect(match).toHaveBeenLastCalledWith({
      phase: 'break',
      round: 2,
      wins: [2, 0],
      winner: 0,
      ranking,
    });
    expect(draw()).toEqual(expect.arrayContaining(['Left wins round 2', 'Left 2 – 0 Right']));
    // Over the far half of the table.
    expect(y('Left wins round 2')).toBeCloseTo(1500 * 0.3);
    expect(y('Left 2 – 0 Right')).toBeLessThan(1500 / 2);

    send({ phase: 'end', round: 2, wins: [2, 0], winner: 0, ranking });
    // Title, winners, podium (step numbers, goals, names), points ranking.
    expect(draw()).toEqual(
      expect.arrayContaining([
        '🏆 Left team wins',
        'p1',
        'p2',
        '1',
        '2',
        '3',
        '5 goals',
        '2 goals',
        'Points',
        '1. p1',
        '3. p3',
      ]),
    );
    // The two still there stand on it, most goals first; nobody on the third step.
    expect(stand().top.map(r => r.id)).toEqual([2, 1]);
    // Its place in the 3D view: the first over the second.
    expect(y('p2')).toBeLessThan(y('p1')!);
    expect(texts.some(t => t.includes('more'))).toBe(false);

    // 16 players: the ranking shows what fits, then "+N more"; the podium is full.
    send({
      phase: 'end',
      round: 3,
      wins: [2, 1],
      winner: 0,
      ranking: Array.from({ length: 16 }, (_, i) => rank(i + 1, (i % 2) as 0 | 1, i)),
    });
    expect(draw()).toEqual(
      expect.arrayContaining(['1. p1', '4. p4', '+12 more', 'p16', '15 goals', 'p14']),
    );
    expect(texts).not.toContain('5. p5');
    expect(stand().top.map(r => r.id)).toEqual([16, 15, 14]);
    expect(stand().crowd).toHaveLength(16);

    expect(match).toHaveBeenCalledTimes(6);
    game.destroy();
    expect(socket.onmessage).toBeNull();
    expect(document.body.childElementCount).toBe(0);
  });

  it('past one table: shows its own players and number, waits for the others with their scores', () => {
    const texts = fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    const match = vi.fn();
    game.on('match', match);
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify(m) });
    const draw = () => {
      texts.length = 0;
      frame(0);
      return texts;
    };
    socket.onopen!();
    const players = [
      { id: 0, name: 'Ana', color: '#f00', team: 0, table: 1 },
      { id: 1, name: 'Bob', color: '#0f0', team: 1, table: 1 },
      { id: 2, name: 'Cyd', color: '#00f', team: 0, table: 0 },
      { id: 3, name: 'Dan', color: '#ff0', team: 1, table: 0 },
    ];
    send({ t: 'roster', you: 0, players });
    const boards = [{ score: [1, 0] }, { score: [0, 0] }];
    send({
      t: 'match',
      phase: 'play',
      round: 1,
      rounds: 3,
      goals: 3,
      wins: [0, 0],
      table: 1,
      boards,
    });
    expect(draw()).toEqual(
      expect.arrayContaining(['Round 1/3 · 0–0 · first to 3 · table 2/2', 'Ana', 'Bob']),
    );
    // The other table's players are not in the bands.
    expect(texts).not.toContain('Cyd');

    // A goal at the other table: the boards follow, no new round state.
    send({ t: 'boards', boards: [{ score: [2, 0] }, { score: [0, 0] }] });
    expect(match).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'play', boards: [{ score: [2, 0] }, { score: [0, 0] }] }),
    );

    // This table won by Right: the others still play.
    const left = [{ score: [2, 1] }, { score: [0, 3], winner: 1 }];
    send({ t: 'match', phase: 'break', round: 1, wins: [0, 0], table: 1, won: 1, boards: left });
    expect(draw()).toEqual(
      expect.arrayContaining(['Right wins table 2', 'Waiting for table 1 2:1']),
    );
    // Then the round.
    send({
      t: 'match',
      phase: 'break',
      round: 1,
      wins: [1, 0],
      winner: 0,
      table: 1,
      won: 1,
      boards,
    });
    expect(draw()).toEqual(expect.arrayContaining(['Left wins round 1', 'Left 1 – 0 Right']));
    game.destroy();
  });

  it('counts down 3, 2, 1 over the rink centre, then PLAY! for 600 ms; nothing in other phases', () => {
    const texts = fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    const send = (phase: string, left?: number) =>
      socket.onmessage!({
        data: JSON.stringify({
          t: 'match',
          phase,
          left,
          round: 1,
          rounds: 3,
          goals: 10,
          wins: [0, 0],
        }),
      });
    const OVERLAY = ['3', '2', '1', 'PLAY!'];
    /** The overlay texts drawn at time t (the shadow, then the label). */
    const at = (t: number) => {
      clock.mockReturnValue(t);
      texts.length = texts.at.length = texts.alphas.length = 0;
      frame(0);
      return texts.filter(s => OVERLAY.includes(s));
    };
    socket.onopen!();
    socket.onmessage!({
      data: JSON.stringify({
        t: 'roster',
        you: 3,
        players: [{ id: 3, name: 'Ana', color: '#f00', team: 0 }],
      }),
    });
    socket.onmessage!({
      data: encodeSnapshot({
        tick: 1,
        score: [0, 0],
        puck: { x: 1000, y: 560, vx: 0, vy: 0 },
        paddles: [{ id: 3, x: 400, y: 450 }],
      }),
    });

    send('wait');
    expect(at(1000)).toEqual([]);
    send('ready', 3000);
    expect(at(1000)).toEqual(['3', '3']);
    // The round line stays at the top.
    expect(texts).toContain('Round 1/3 · 0–0 · first to 10');
    // Big, over the rink centre: on a 300 px canvas (0.15 px per unit), some 70 px tall.
    /** Canvas px of the label (drawn after its shadow) at time t. */
    const size = (t: number) => (at(t), texts.at.filter(([s]) => OVERLAY.includes(s)).at(-1)![2]);
    expect(texts.ys.get('3')).toBeCloseTo(1500 / 2);
    expect(size(1000)).toBeGreaterThan(60);
    // Pops in big, settles, then swells and fades out within its second.
    expect(size(1000)).toBeGreaterThan(size(1300));
    expect(size(1900)).toBeGreaterThan(size(1300));
    expect(at(1950)).toEqual(['3', '3']);
    expect(Math.min(...texts.alphas)).toBeLessThan(0.2);
    expect(at(2000)).toEqual(['2', '2']);
    expect(at(2999)).toEqual(['2', '2']);
    expect(at(3500)).toEqual(['1', '1']);
    // A late 'play' message: 1 stays (faded out), never 0.
    expect(at(4100)).toEqual(['1', '1']);

    send('play');
    expect(at(4100)).toEqual(['PLAY!', 'PLAY!']);
    expect(at(4650)).toEqual(['PLAY!', 'PLAY!']);
    expect(at(4700)).toEqual([]);
    expect(at(9000)).toEqual([]);

    // A joiner mid-countdown counts from the time left in its message.
    send('ready', 1200);
    expect(at(9000)).toEqual(['2', '2']);
    expect(at(9300)).toEqual(['1', '1']);
    // Back to waiting (a team emptied): no countdown, no PLAY!.
    send('wait');
    expect(at(9300)).toEqual([]);
    // 'play' that does not end a countdown (a refit after a goal): no PLAY!.
    send('play');
    expect(at(9300)).toEqual([]);
    send('break');
    expect(at(9300)).toEqual([]);
    game.destroy();
  });

  it('moves the own paddle in the countdown and keeps the pointer as its target into play', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>(
        'canvas:last-of-type',
      )!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const send = (phase: string) =>
      socket.onmessage!({
        data: JSON.stringify({ t: 'match', phase, left: 3000, round: 1, wins: [0, 0] }),
      });
    const snap = (y: number) =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 1,
          score: [0, 0],
          puck: { x: 1000, y: 560, vx: 0, vy: 0 },
          paddles: [{ id: 3, x: 400, y }],
        }),
      });
    /** World y of the own paddle drawn at time t. */
    const name = (t: number) => {
      clock.mockReturnValue(t);
      frame(0);
      return last().paddles[0].y;
    };
    send('ready');
    snap(450);
    const still = name(0);
    // Pointer at y 250: the input goes out, and the paddle gets there locally within 100 ms.
    canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, clientY: 180 }));
    const moved = name(100);
    expect(decodeInput(socket.sent.at(-1) as ArrayBuffer)).toEqual({ x: 250, y: 250 });
    expect(moved).toBeCloseTo(still - 200);
    // Play: the host had it half-way; the pointer, still, remains the target.
    send('play');
    snap(350);
    expect(name(200)).toBeCloseTo(moved);
    // A new round (respawn): the target is dropped, the paddle stays where the host has it.
    send('ready');
    snap(450);
    expect(name(300)).toBeCloseTo(still);
    game.destroy();
  });

  it('draws each scene in 3D with its obstacles at the snapshot tick; the classic table bare', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const scene = (arena: string, more = {}) =>
      socket.onmessage!({
        data: JSON.stringify({
          t: 'match',
          phase: 'play',
          arena,
          round: 1,
          rounds: 3,
          goals: 10,
          wins: [0, 0],
          ...more,
        }),
      });
    const snap = (x: number, vx: number) =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 42,
          score: [0, 0],
          puck: { x, y: 600, vx, vy: 0 },
          paddles: [{ id: 3, x: 400, y: 450 }],
        }),
      });
    const draw = () => {
      vi.mocked(obstacles).mockClear();
      frame(0);
      return last();
    };
    snap(300, 0);

    // Before any match message: the ice, at the snapshot tick, its iceberg and penguin.
    expect(draw()).toMatchObject({ arena: 'ice', size: 1 });
    expect(obstacles).toHaveBeenCalledWith(
      'ice',
      expect.any(Number),
      1,
      7,
      0,
      expect.any(Array),
      expect.any(Array),
    );
    expect(vi.mocked(obstacles).mock.calls[0][1]).toBeGreaterThanOrEqual(42);
    expect(last().obs.map(({ o }) => o.kind)).toEqual(['iceberg', 'penguin']);
    expect(last().puck).toMatchObject({ x: 300, y: 600, r: PUCK_R, fast: false });
    expect(last().paddles).toEqual([{ x: 400, y: 450, r: PADDLE_R, color: '#f00', alpha: 1 }]);
    // The puck just hit both: their hit times reach the view; long ago, at rest.
    fake.hits.push(performance.now(), performance.now());
    expect(draw().obs.map(o => o.age)).toEqual([expect.closeTo(0, -1), expect.closeTo(0, -1)]);
    fake.hits.splice(0, 2, -5000, -5000);
    expect(draw().obs.every(o => o.age > 5000)).toBe(true);
    // A fast puck: the view leaves a trail.
    snap(600, 2000);
    expect(draw().puck!.fast).toBe(true);

    // Each scene its own obstacles; the classic table none.
    for (const [arena, kinds] of [
      ['sea', ['vortex', 'shark']],
      ['desert', ['whirlwind', 'genie']],
      ['classic', []],
    ] as const) {
      scene(arena);
      snap(300, 0);
      expect(draw().arena).toBe(arena);
      expect(last().obs.map(({ o }) => o.kind)).toEqual(kinds);
    }
    game.destroy();
  });
  it('draws a bigger rink in world units, the size passed on; the pointer maps through it', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const scene = (arena: string, more = {}) =>
      socket.onmessage!({
        data: JSON.stringify({
          t: 'match',
          phase: 'play',
          arena,
          round: 1,
          rounds: 3,
          goals: 10,
          wins: [0, 0],
          ...more,
        }),
      });
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector('canvas:last-of-type')!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    const snap = (size: number) =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 42,
          score: [0, 0],
          puck: { x: 1000 * size, y: 560 * size, vx: 0, vy: 0 },
          paddles: [{ id: 3, x: 400 * size, y: 450 * size }],
        }),
      });
    const draw = () => {
      vi.mocked(obstacles).mockClear();
      frame(0);
      return last();
    };
    // Size 2, 5 obstacles, icebergs placed by seed 99: requested as such, drawn in world units.
    scene('ice', { size: 2, count: 5, seed: 99 });
    snap(2);
    expect(draw().size).toBe(2);
    expect(obstacles).toHaveBeenCalledWith(
      'ice',
      expect.any(Number),
      2,
      5,
      99,
      expect.any(Array),
      expect.any(Array),
    );
    expect(last().paddles[0]).toMatchObject({ x: 800, y: 900 });
    // The pointer maps to world units, and the clamp gets the size.
    const move = () =>
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, clientY: 180 }));
    move();
    frame(0);
    expect(decodeInput(socket.sent.at(-1) as ArrayBuffer)).toEqual({ x: 1000, y: 500 });
    expect(clampPaddle).toHaveBeenLastCalledWith(0, 1000, expect.closeTo(500), 2, PADDLE_R);
    // Back to the defaults (no size in the message): size 1.
    scene('ice');
    snap(1);
    expect(draw().size).toBe(1);
    move();
    frame(0);
    expect(decodeInput(socket.sent.at(-1) as ArrayBuffer)).toEqual({ x: 500, y: 250 });
    game.destroy();
  });
  it('shows a message instead of the game without WebGL2, and ignores the pointer', () => {
    gl.on = false;
    const texts = fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    socket.onmessage!({ data: JSON.stringify({ t: 'match', phase: 'wait', round: 0 }) });
    frame(0);
    expect(texts).toContain('Your browser cannot show the game (WebGL2 is off)');
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector('canvas:last-of-type')!;
    canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: 10 }));
    expect(socket.sent.filter(d => typeof d != 'string')).toEqual([]);
    expect(views).toEqual([]);
    game.destroy();
  });
  it('has a full screen button on the wrapper, unless disabled or unsupported', async () => {
    const fs = (on: boolean) =>
      Object.defineProperty(document, 'fullscreenEnabled', { value: on, configurable: true });
    const mount = (opts: object = {}) => {
      const socket = fakeSocket();
      const game = airHockey(document.body, { name: 'Ana', socket, ...opts });
      const wrap = document.body.lastElementChild as HTMLElement;
      return { game, wrap, button: wrap.shadowRoot!.querySelector('button')! };
    };
    const request = vi.fn(() => Promise.resolve());
    const exit = vi.fn(() => Promise.reject(new Error('not in full screen')));
    HTMLElement.prototype.requestFullscreen = request;
    document.exitFullscreen = exit;
    let current: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', {
      get: () => current,
      configurable: true,
    });

    fs(true);
    const { game, wrap, button } = mount();
    expect(button.hidden).toBe(false);
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Full screen');
    const lock = vi.fn(() => Promise.reject(new Error('not supported')));
    vi.stubGlobal('screen', { orientation: { lock } });
    button.click();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.contexts[0]).toBe(wrap);
    // Then landscape, where the browser allows it: a refusal is fine.
    await vi.waitFor(() => expect(lock).toHaveBeenCalledWith('landscape'));
    // Entered: the label and the icon say how to leave; the button leaves.
    const icon = button.querySelector('path')!.getAttribute('d');
    current = wrap;
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(button.getAttribute('aria-label')).toBe('Exit full screen');
    expect(button.querySelector('path')!.getAttribute('d')).not.toBe(icon);
    button.click();
    expect(exit).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    // Left with Escape: back to the first state.
    current = null;
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(button.getAttribute('aria-label')).toBe('Full screen');
    expect(button.querySelector('path')!.getAttribute('d')).toBe(icon);
    game.destroy();

    expect(mount({ fullscreen: false }).button.hidden).toBe(true);
    fs(false);
    expect(mount().button.hidden).toBe(true);
    vi.unstubAllGlobals();
    // @ts-expect-error jsdom has none: restore that
    delete document.fullscreenEnabled;
    delete (document as { fullscreenElement?: unknown }).fullscreenElement;
  });

  it('asks to turn a phone held upright sideways, in a hint over the canvas', () => {
    const game = airHockey(document.body, { name: 'Ana', socket: fakeSocket() });
    const root = document.body.lastElementChild!.shadowRoot!;
    expect(root.querySelector('p')!.textContent).toBe('Turn your phone sideways');
    expect(root.querySelector('style')!.textContent).toContain(
      '@media (orientation:portrait) and (pointer:coarse) and (max-width:600px){p{display:grid}}',
    );
    game.destroy();
  });

  it('mutes and unmutes from its button, hidden with the sound option off', () => {
    const game = airHockey(document.body, { name: 'Ana', socket: fakeSocket() });
    const mute = document.body.lastElementChild!.shadowRoot!.querySelectorAll('button')[1];
    expect(mute.hidden).toBe(false);
    expect(mute.getAttribute('aria-label')).toBe('Sound off');
    mute.click();
    expect(mute.getAttribute('aria-label')).toBe('Sound on');
    mute.click();
    expect(mute.getAttribute('aria-label')).toBe('Sound off');
    game.destroy();
    const quiet = airHockey(document.body, { name: 'Ana', socket: fakeSocket(), sound: false });
    expect(document.body.lastElementChild!.shadowRoot!.querySelectorAll('button')[1].hidden).toBe(
      true,
    );
    quiet.destroy();
  });

  it('fills its container: the canvas takes the whole box, whatever its shape', () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resized = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const game = airHockey(document.body, { name: 'Ana', socket: fakeSocket(), fill: true });
    const root = (document.body.lastElementChild as HTMLElement).shadowRoot!;
    expect(root.querySelector('style')!.textContent).toContain(':host{display:block;height:100%}');
    expect(root.querySelector('div')!.className).toBe('fill');
    const canvas = root.querySelector<HTMLCanvasElement>('canvas:last-of-type')!;
    // A browser window: 1600 × 800 CSS px, all of it.
    Object.defineProperties(canvas, { clientWidth: { value: 1600 }, clientHeight: { value: 800 } });
    resized();
    expect([canvas.width, canvas.height]).toEqual([1600, 800]);
    game.destroy();
    // Without fill, the page sets the width: nothing is forced.
    airHockey(document.body, { name: 'Ana', socket: fakeSocket() }).destroy();
    expect(document.body.querySelector('div')).toBeNull();
  });

  it('fills a phone on its side: the HUD in the top corners', () => {
    const texts = fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resized = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    const root = document.body.firstElementChild!.shadowRoot!;
    // The style gives the canvas that aspect on a landscape screen at most 500 px high.
    expect(root.querySelector('style')!.textContent).toContain(
      '@media (orientation:landscape) and (max-height:500px){canvas{aspect-ratio:2.6}}',
    );
    const canvas = root.querySelector<HTMLCanvasElement>('canvas:last-of-type')!;
    Object.defineProperties(canvas, {
      clientWidth: { value: 844 },
      clientHeight: { value: 324 },
    });
    resized();
    expect([canvas.width, canvas.height]).toEqual([844, 324]);

    socket.onopen!();
    const players = [
      { id: 3, name: 'Ana', color: '#f00', team: 0 },
      { id: 4, name: 'Bob', color: '#0f0', team: 1 },
    ];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify({ t: 'match', ...m }) });
    send({ phase: 'wait', round: 0, wins: [0, 0] });
    texts.length = 0;
    frame(0);
    // On the waiting screen over the rink, centred on the canvas (taller than it), under the logo.
    expect(texts.ys.get('Waiting for a player on each side')).toBeCloseTo(
      (W * 324) / 844 / 2 + 1125 * 0.2,
    );
    expect(texts).toContain('Left 1 · Right 1');

    socket.onmessage!({
      data: encodeSnapshot({
        tick: 1,
        score: [4, 2],
        puck: { x: 1, y: 1, vx: 0, vy: 0 },
        paddles: [{ id: 3, x: 400, y: 450 }],
      }),
    });
    send({ phase: 'play', round: 2, rounds: 3, goals: 10, wins: [1, 0] });
    texts.length = 0;
    frame(0);
    // Each score on its own, in its corner; the round line between them.
    expect(texts).toEqual(
      expect.arrayContaining(['Left', 'Right', '4', '2', 'Round 2/3 · 1–0 · first to 10']),
    );
    expect(texts).not.toContain('4 : 2');
    expect(texts.ys.get('Left')).toBeLessThan(250);
    game.destroy();
    vi.unstubAllGlobals();
  });

  it('maps the pointer through the canvas rect after the canvas changes size', () => {
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    socket.onmessage!({ data: JSON.stringify({ t: 'match', phase: 'play', size: 2 }) });
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>(
        'canvas:last-of-type',
      )!;
    const input = (rect: DOMRect, fx: number, fy: number) => {
      canvas.getBoundingClientRect = () => rect;
      canvas.dispatchEvent(
        new MouseEvent('pointermove', {
          clientX: rect.left + rect.width * fx,
          clientY: rect.top + rect.height * fy,
        }),
      );
      frame(0);
      return decodeInput(socket.sent.filter(d => typeof d != 'string').at(-1) as ArrayBuffer);
    };
    // The same spot of the drawn canvas, in the page and letterboxed in full screen.
    const page = input({ left: 16, top: 60, width: 1000, height: 600 } as DOMRect, 0.25, 0.5);
    expect(page).toEqual({ x: W / 2, y: (750 - TOP) * 2 });
    const full = input({ left: 60, top: 0, width: 1800, height: 1080 } as DOMRect, 0.25, 0.5);
    expect(full).toEqual(page);
    game.destroy();
  });

  it('hands each obstacle state to the 3D view: hits, removal from where it was, ghost, return', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const scene = (arena: string, more = {}) =>
      socket.onmessage!({
        data: JSON.stringify({
          t: 'match',
          phase: 'play',
          arena,
          round: 1,
          rounds: 3,
          goals: 10,
          wins: [0, 0],
          ...more,
        }),
      });
    scene('ice');
    socket.onmessage!({
      data: encodeSnapshot({
        tick: 4000,
        score: [0, 0],
        puck: { x: 300, y: 600, vx: 0, vy: 0 },
        paddles: [],
      }),
    });
    const draw = () => {
      vi.mocked(obstacles).mockClear();
      frame(0);
      return last().obs;
    };
    // Ticks (240 Hz): seconds since removal. Iceberg 0, penguin 1.
    const sec = (v: number) => v * 240;
    const set = (berg: [number, number], pen: [number, number], angle = 0) =>
      (fake.obs = [
        { hits: berg[0], since: berg[1], angle: 0 },
        { hits: pen[0], since: pen[1], angle },
      ]);
    // Missing states: intact and in play.
    fake.obs = undefined;
    expect(draw().map(o => [o.hits, o.ms])).toEqual([
      [0, -1],
      [0, -1],
    ]);
    // Two hits: the iceberg's damage.
    set([2, -1], [0, -1]);
    expect(draw()[0]).toMatchObject({ hits: 2, ms: -1 });
    // Shattered 0.3 s ago: ms since; broken a second time, it shatters where the first return
    // put it (one removal less), and its ghost and return go where the second one does.
    fake.obs = [{ hits: 3, since: sec(0.3), angle: 0, times: 2 }];
    expect(draw()[0].ms).toBeCloseTo(300);
    expect(obstacles).toHaveBeenCalledWith('ice', expect.any(Number), 1, 7, 0, [2], [0]);
    expect(obstacles).toHaveBeenCalledWith('ice', expect.any(Number), 1, 7, 0, [1]);
    // Penguin shot out 0.5 s ago along +y: from where it was at removal, the way it was shot.
    set([0, -1], [1, sec(0.5)], Math.PI / 2);
    expect(draw()[1]).toMatchObject({ angle: Math.PI / 2, ms: expect.closeTo(500) });
    expect(obstacles).toHaveBeenCalledWith(
      'ice',
      expect.closeTo(4000 - sec(0.5), -1),
      1,
      7,
      0,
      expect.any(Array),
    );
    // Back in play: the time since it came back, for its pop.
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    set([0, -1], [0, -1]);
    expect(draw()[1].back).toBe(0);
    clock.mockReturnValue(now + 400);
    expect(draw()[1].back).toBeCloseTo(400);
    fake.obs = undefined;
    game.destroy();
  });
  it('swallows the puck at sea, down a vortex or into a shark; a splash where a vortex lets it up', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const scene = (arena: string, more = {}) =>
      socket.onmessage!({
        data: JSON.stringify({
          t: 'match',
          phase: 'play',
          arena,
          round: 1,
          rounds: 3,
          goals: 10,
          wins: [0, 0],
          ...more,
        }),
      });
    scene('sea');
    // Each one a new score: the puck jumps there, no easing toward it.
    let goals = 0;
    const snap = (puck = { x: 300, y: 600 }, held = -1) =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 4000,
          score: [0, goals++],
          puck: { ...puck, vx: 0, vy: 0 },
          paddles: [],
          live: true,
          held,
          left: 1,
        }),
      });
    const puck = () => (frame(0), last().puck!.r);
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    snap();
    expect(puck()).toBe(PUCK_R);
    // Held by the vortex (r 70 at 700, 300): smaller down its funnel, gone at its centre; in the
    // shark's belly, gone too.
    snap({ x: 735, y: 300 }, 0);
    expect(puck()).toBeGreaterThan(0);
    expect(puck()).toBeLessThan(PUCK_R * 0.51);
    snap({ x: 700, y: 300 }, 0);
    expect(puck()).toBe(0);
    snap({ x: 1000, y: 500 }, 1);
    expect(puck()).toBe(0);
    // Spat out by the shark: no splash.
    snap();
    expect(puck()).toBe(PUCK_R);
    expect(last().splash).toBeUndefined();
    // Let up by the vortex: a splash where it surfaces, the puck popping up past its size.
    snap({ x: 700, y: 300 }, 0);
    frame(0);
    clock.mockReturnValue(now + 1000);
    snap({ x: 1200, y: 500 });
    frame(0);
    expect(last().splash).toEqual({ x: 1200, y: 500, q: 0 });
    const at = (ms: number) => (clock.mockReturnValue(now + 1000 + ms), puck());
    expect(at(60)).toBeLessThan(PUCK_R);
    expect(at(300)).toBeGreaterThan(PUCK_R * 1.05);
    expect(last().splash!.q).toBeCloseTo(300 / 700);
    expect(at(800)).toBeCloseTo(PUCK_R);
    expect(last().splash).toBeUndefined();
    game.destroy();
  });
  it('draws the extra defenders in a crease as see-through ghosts', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    // Three teammates, interpolated (the own paddle, 9, is not among them).
    const players = [1, 2, 3].map(id => ({ id, name: `P${id}`, color: '#f00', team: 0 }));
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 9, players }) });
    const t0 = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(t0);
    socket.onmessage!({
      data: JSON.stringify({
        t: 'match',
        phase: 'play',
        arena: 'classic',
        round: 1,
        rounds: 3,
        goals: 10,
        wins: [0, 0],
      }),
    });
    const snap = (x: number) =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 0,
          score: [0, 0],
          puck: { x: 1000, y: 300, vx: 0, vy: 0 },
          paddles: [
            { id: 1, x, y: 562 },
            { id: 2, x: x + 50, y: 480 },
            { id: 3, x: x + 50, y: 650 },
          ],
        }),
      });
    const alphas = () => (frame(0), last().paddles.map(p => p.alpha));
    // Three defenders in their crease: the nearest solid, the two others see-through. Right
    // outside it, all three solid.
    snap(CREASE + 100);
    expect(alphas()).toEqual([1, 1, 1]);
    clock.mockReturnValue(t0 + 20);
    snap(100);
    clock.mockReturnValue(t0 + 200);
    expect(alphas()).toEqual([1, 0.35, 0.35]);
    game.destroy();
  });
  it("casts a genie's spell in the 3D view: bolt to the victim, the seconds left over it", () => {
    const texts = fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const players = [{ id: 3, name: 'Ana', color: '#f00', team: 0 }];
    socket.onmessage!({ data: JSON.stringify({ t: 'roster', you: 3, players }) });
    const scene = (arena: string, more = {}) =>
      socket.onmessage!({
        data: JSON.stringify({
          t: 'match',
          phase: 'play',
          arena,
          round: 1,
          rounds: 3,
          goals: 10,
          wins: [0, 0],
          ...more,
        }),
      });
    scene('desert');
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    socket.onmessage!({
      data: encodeSnapshot({
        tick: 42,
        score: [0, 0],
        puck: { x: 300, y: 600, vx: 0, vy: 0 },
        paddles: [
          { id: 3, x: 400, y: 450 },
          { id: 7, x: 1400, y: 450 },
        ],
      }),
    });
    clock.mockReturnValue(now + 100);
    // The genie is obstacle 1 (1000, 500), struck `cast` ticks ago.
    const spell = (cast: number) => {
      fake.obs = [
        { hits: 0, since: -1, angle: 0 },
        { hits: 0, since: -1, angle: 0, cast, victim: 7 },
      ];
      texts.length = 0;
      frame(0);
      return last().spells;
    };
    expect(spell(-1)).toEqual([]);
    expect(texts).not.toContain('5');
    expect(spell(0)).toEqual([{ gx: 1000, gy: 500, vx: 1400, vy: 450, left: 1, fade: 0 }]);
    expect(texts).toContain('5');
    const late = spell(STUN - 24);
    expect(late[0].left).toBeCloseTo(24 / STUN);
    expect(late[0].fade).toBeGreaterThan(0);
    expect(texts).toContain('1');
    fake.obs = undefined;
    clock.mockRestore();
    game.destroy();
  });
});

describe('feedback', () => {
  it('names the scorer under GOAL!, lights the boards, shakes the table, buzzes a phone', () => {
    const texts = fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const buzz = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: buzz, configurable: true });
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify(m) });
    const p = (id: number, team: Team) => ({ id, name: `p${id}`, color: '#0f0', team });
    send({ t: 'roster', you: 0, players: [p(0, 0), p(1, 1)] });
    send({ t: 'match', phase: 'play', arena: 'ice', round: 1, rounds: 3, goals: 3, wins: [0, 0] });
    const snap = () =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 9,
          score: [0, 0],
          puck: { x: 1200, y: 600, vx: 0, vy: 0 },
          paddles: [{ id: 0, x: 400, y: 450 }],
        }),
      });
    snap();
    frame(0);
    expect(last().lit).toBeUndefined();
    const gl3 = document.body.firstElementChild!.shadowRoot!.querySelector('canvas')!;
    expect(gl3.style.translate).toBe('');
    // Our goal, by p0: the name in gold boards, a buzz in three beats, the table shaken.
    send({ t: 'goal', team: 0, score: [1, 0], by: 0 });
    snap();
    frame(0);
    expect(texts).toContain('GOAL!');
    expect(texts).toContain('p0');
    expect(last().lit?.[1]).toBe('#fc3');
    expect(buzz).toHaveBeenLastCalledWith([60, 50, 160]);
    expect(gl3.style.translate).not.toBe('');
    // p1 puts it in their own net: an own goal for us, against them; seen from our side, gold.
    texts.splice(0);
    send({ t: 'goal', team: 0, score: [2, 0], by: 1 });
    snap();
    frame(0);
    expect(texts).toContain('OWN GOAL!');
    expect(texts).toContain('p1');
    // Against us: red, one long buzz.
    send({ t: 'goal', team: 1, score: [2, 1] });
    snap();
    frame(0);
    expect(last().lit?.[1]).toBe('#f43');
    expect(buzz).toHaveBeenLastCalledWith(120);
    game.destroy();
  });

  it('puts the puck in the colour of the other mallet that touches it, a ring there', () => {
    fakeContext();
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    let t = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => t);
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify(m) });
    send({
      t: 'roster',
      you: 0,
      players: [
        { id: 0, name: 'Ana', color: '#f00', team: 0 },
        { id: 1, name: 'Bob', color: '#00f', team: 1 },
      ],
    });
    send({ t: 'match', phase: 'play', arena: 'ice', round: 1, rounds: 3, goals: 3, wins: [0, 0] });
    const snap = (bx: number) =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 9,
          score: [0, 0],
          puck: { x: 1600, y: 600, vx: 0, vy: 0 },
          paddles: [
            { id: 0, x: 400, y: 450 },
            { id: 1, x: bx, y: 600 },
          ],
        }),
      });
    snap(2200);
    t += 1000;
    frame(0);
    expect(last().tint).toBeFalsy();
    expect(last().rings).toEqual([]);
    snap(1600 + PADDLE_R + PUCK_R);
    t += 1000;
    frame(0);
    expect(last().tint).toBe('#00f');
    expect(last().rings).toEqual([[1600, 600, 0, '#00f']]);
    // Still on it: one ring, not one per frame, gone after a while.
    t += 100;
    frame(0);
    expect(last().rings).toHaveLength(1);
    t += 500;
    frame(0);
    expect(last().rings).toEqual([]);
    clock.mockRestore();
    game.destroy();
  });

  it('rings where the own mallet goes while it lags behind the pointer', () => {
    fakeContext();
    let t = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => t);
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => ((frame = cb), 1));
    const socket = fakeSocket();
    const game = airHockey(document.body, { name: 'Ana', socket });
    socket.onopen!();
    const canvas =
      document.body.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>(
        'canvas:last-of-type',
      )!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify(m) });
    send({ t: 'roster', you: 3, players: [{ id: 3, name: 'Ana', color: '#f00', team: 0 }] });
    send({ t: 'match', phase: 'play', arena: 'ice', round: 1, rounds: 3, goals: 3, wins: [0, 0] });
    const snap = (x: number, y: number) =>
      socket.onmessage!({
        data: encodeSnapshot({
          tick: 9,
          score: [0, 0],
          puck: { x: 1200, y: 600, vx: 0, vy: 0 },
          paddles: [{ id: 3, x, y }],
        }),
      });
    snap(250, 250);
    canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, clientY: 180 }));
    frame(0);
    // Under the pointer (250, 250): no ring.
    expect(last().aim).toBeUndefined();
    // The pointer far ahead of the mallet, a second later (the filter takes it as is): a ring
    // there, in its colour, before the mallet catches up.
    t += 1000;
    snap(250, 250);
    canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 400, clientY: 400 }));
    t += 16;
    frame(0);
    expect(last().aim).toEqual([expect.any(Number), expect.any(Number), '#f00']);
    expect(last().aim![0]).toBeGreaterThan(300);
    clock.mockRestore();
    game.destroy();
  });
});

describe('game sounds', () => {
  it('joins and leaves, cheers and groans, a table, the round after the wait, the podium', () => {
    heard.splice(0);
    const socket = fakeSocket();
    airHockey(document.body, { name: 'Ana', socket });
    const send = (m: object) => socket.onmessage!({ data: JSON.stringify(m) });
    const p = (id: number, team: Team) => ({ id, name: `p${id}`, color: '#f00', team });
    send({ t: 'roster', you: 0, players: [p(0, 0), p(1, 1)] });
    send({ t: 'roster', you: 0, players: [p(0, 0), p(1, 1), p(2, 1)] });
    send({ t: 'roster', you: 0, players: [p(0, 0), p(1, 1)] });
    const match = { t: 'match', arena: 'sea', goals: 3, round: 1, rounds: 3, wins: [0, 0] };
    send({ ...match, phase: 'play' });
    send({ t: 'goal', team: 0, score: [1, 0] });
    send({ t: 'goal', team: 1, score: [1, 3] });
    // Our table lost, the others still play; then the round goes to our team after all.
    send({ ...match, phase: 'break', won: 1 });
    send({ ...match, phase: 'break', won: 1, winner: 0 });
    send({ ...match, phase: 'play', arena: 'desert' });
    send({ ...match, phase: 'end', winner: 1 });
    expect(heard.filter(h => h != 'scene:undefined')).toEqual([
      'join',
      'leave',
      'scene:sea',
      'goal',
      'cheer@0.6',
      'conceded',
      'groan',
      'scene:sea',
      'untable',
      'scene:sea',
      'win',
      'scene:desert',
      'scene:sea',
      'lose',
      'podium',
    ]);
  });
});
