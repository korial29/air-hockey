// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AMBIENCE, SOUNDS, sound } from './sound';

/** A Web Audio context that records the nodes started. */
class FakeAudio {
  static last?: FakeAudio;
  state = 'suspended';
  currentTime = 0;
  sampleRate = 8000;
  destination = {};
  started: string[] = [];
  stopped: string[] = [];
  closed = false;
  constructor() {
    FakeAudio.last = this;
  }
  resume() {
    this.state = 'running';
  }
  close() {
    this.closed = true;
  }
  param = () => ({ setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  node = (type: string) => {
    const n = {
      type,
      gain: this.param(),
      frequency: this.param(),
      Q: this.param(),
      loop: false,
      connect: (o: unknown) => o,
      start: () => this.started.push(n.loop ? 'loop' : n.type),
      stop: () => this.stopped.push(n.loop ? 'loop' : n.type),
    };
    return n;
  };
  createGain = () => this.node('gain');
  createOscillator = () => this.node('osc');
  createBufferSource = () => this.node('noise');
  createBiquadFilter = () => this.node('filter');
  createBuffer = () => ({ getChannelData: () => new Float32Array(8) });
}

describe('sound', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudio);
    localStorage.clear();
    FakeAudio.last = undefined;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('stays silent until the first press, then plays each note of a sound', () => {
    const target = new EventTarget();
    const ac = new AbortController();
    const s = sound(target, ac.signal);
    s.play('hit');
    expect(FakeAudio.last).toBeUndefined();
    target.dispatchEvent(new Event('pointerdown'));
    s.play('hit');
    expect(FakeAudio.last!.started).toEqual(['triangle', 'noise']);
    s.play('nothing');
    expect(FakeAudio.last!.started).toHaveLength(2);
    ac.abort();
    expect(FakeAudio.last!.closed).toBe(true);
  });

  it('remembers mute, and the sound option off keeps it silent', () => {
    const target = new EventTarget();
    const s = sound(target, new AbortController().signal);
    target.dispatchEvent(new Event('pointerdown'));
    s.muted = true;
    s.play('goal');
    expect(FakeAudio.last!.started).toHaveLength(0);
    expect(sound(new EventTarget(), new AbortController().signal).muted).toBe(true);
    s.muted = false;
    const off = sound(target, new AbortController().signal, false);
    target.dispatchEvent(new Event('pointerdown'));
    off.play('goal');
    expect(FakeAudio.last!.started).toHaveLength(0);
  });

  it('loops the ambience of the scene once unlocked, swaps it, stops it muted or on classic', async () => {
    const target = new EventTarget();
    const s = sound(target, new AbortController().signal);
    s.scene('ice');
    expect(FakeAudio.last).toBeUndefined();
    target.dispatchEvent(new Event('pointerdown'));
    await Promise.resolve();
    const a = FakeAudio.last!;
    // The noise loop and its swell.
    expect(a.started).toEqual(['loop', 'osc']);
    s.scene('ice');
    expect(a.started).toHaveLength(2);
    s.scene('sea');
    expect(a.stopped).toEqual(['loop', 'osc']);
    expect(a.started).toEqual(['loop', 'osc', 'loop', 'osc']);
    s.muted = true;
    expect(a.stopped).toHaveLength(4);
    s.scene('desert');
    expect(a.started).toHaveLength(4);
    s.muted = false;
    expect(a.started).toHaveLength(6);
    s.scene('classic');
    expect(a.stopped).toHaveLength(6);
    expect(sound(target, new AbortController().signal, false).scene('ice')).toBeUndefined();
  });

  it('has a sound for every obstacle kind and every game event', () => {
    for (const name of [
      'iceberg',
      'penguin',
      'vortex',
      'shark',
      'whirlwind',
      'genie',
      'leave',
      'cheer',
      'groan',
      'whoosh',
      'table',
      'untable',
      'podium',
    ]) {
      expect(SOUNDS[name]?.length).toBeGreaterThan(0);
    }
    for (const notes of Object.values(SOUNDS)) {
      for (const [, f0, f1, d, v] of notes) {
        // Exponential ramps need positive ends.
        expect(Math.min(f0, f1, d, v)).toBeGreaterThan(0);
      }
    }
    expect(Object.keys(AMBIENCE)).toEqual(['ice', 'sea', 'desert']);
  });
});
