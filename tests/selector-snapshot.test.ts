import { describe, expect, it } from 'vitest';
import { selectorSnapshot, shallowEqual } from '../src/core/selectorSnapshot';

describe('selected external store snapshots', () => {
  it('keeps allocating selectors stable through unrelated playback ticks', () => {
    let state = { project: { name: 'Scene' }, playing: true, time: 0 };
    const snapshot = selectorSnapshot(() => state, value => ({ project: value.project, playing: value.playing }), shallowEqual);
    const first = snapshot();
    for (let frame = 1; frame <= 120; frame++) {
      state = { ...state, time: frame / 240 };
      expect(snapshot()).toBe(first);
    }
    state = { ...state, playing: false };
    expect(snapshot()).not.toBe(first);
    expect(snapshot().playing).toBe(false);
  });

  it('reads exact clock changes, including seek and loop wrap', () => {
    let state = { time: 0 };
    const snapshot = selectorSnapshot(() => state, value => value.time);
    for (const time of [1 / 240, 1.237, 5.99, 0, 3.42]) {
      state = { time };
      expect(snapshot()).toBe(time);
    }
  });

  it('reuses committed values after an inline selector is recreated', () => {
    const state = { duration: 6, objectId: 'character' };
    const previous = { duration: 6 };
    const snapshot = selectorSnapshot(() => state, value => ({ duration: value.duration }), shallowEqual, () => ({ value: previous }));
    expect(snapshot()).toBe(previous);
    expect(snapshot()).toBe(previous);
    const changed = selectorSnapshot(() => state, value => ({ objectId: value.objectId }), shallowEqual);
    expect(changed()).toEqual({ objectId: 'character' });
  });

  it('recomputes a changed selector even when the store snapshot stays unchanged', () => {
    const state = { a: 'first', b: 'second' };
    const prior = selectorSnapshot(() => state, value => value.a)();
    const next = selectorSnapshot(() => state, value => value.b, Object.is, () => ({ value: prior }));
    expect(next()).toBe('second');
  });
});
