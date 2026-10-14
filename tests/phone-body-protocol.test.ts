import { describe, expect, it } from 'vitest';
import { phoneMessageSchema, phoneSettingsMessageSchema, phoneStateSchema } from '../src/core/phoneProtocol';

describe('paired iPhone body capture protocol', () => {
  it('keeps body capture optional for existing desktops and phones', () => {
    const state = { aligned: false, recording: false, mode: 'camera' };
    expect(phoneStateSchema.parse(state)).toEqual(state);
    expect(phoneStateSchema.parse(state).bodyTracking ?? false).toBe(false);
    expect(phoneSettingsMessageSchema.parse({ type: 'settings', handTracking: true }))
      .toEqual({ type: 'settings', handTracking: true });
  });

  it('accepts body capture independent of POV, alignment, and hand tracking', () => {
    for (const mode of ['camera', 'pov', 'secondary']) {
      for (const bodyTracking of [true, false]) {
        const state = { aligned: false, recording: false, mode, bodyTracking, handTracking: false };
        expect(phoneStateSchema.parse(state)).toEqual(state);
      }
    }
    for (const bodyTracking of [true, false]) {
      const settings = { type: 'settings', bodyTracking };
      expect(phoneSettingsMessageSchema.parse(settings)).toEqual(settings);
      expect(phoneMessageSchema.parse(settings)).toEqual(settings);
    }
  });

  it('rejects malformed flags and does not invent a new phone role', () => {
    for (const bodyTracking of [1, 0, 'true', null, {}, []]) {
      expect(phoneStateSchema.safeParse({ aligned: false, recording: false, bodyTracking }).success).toBe(false);
      expect(phoneMessageSchema.safeParse({ type: 'settings', bodyTracking }).success).toBe(false);
    }
    expect(phoneMessageSchema.safeParse({ type: 'settings', bodyTracking: undefined }).success).toBe(false);
    expect(phoneStateSchema.safeParse({ aligned: false, recording: false, mode: 'body', bodyTracking: true }).success).toBe(false);
    expect(phoneMessageSchema.safeParse({ type: 'settings', mode: 'body', bodyTracking: true }).success).toBe(false);
  });
});
